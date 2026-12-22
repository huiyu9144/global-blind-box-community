// 社区投稿的数据契约：只接受纯文字盒子，忽略客户端身份与时间，由 GitHub 侧统一盖章。
import crypto from 'node:crypto'

export const SUBMISSION_MARKER = '<!-- qqmh:submission:v1 -->'
export const SCHEMA_VERSION = 1
export const MAX_COMMENT_JSON_CHARS = 48000
export const MAX_DOODLE_CHARS = 12000

const PATTERNS = new Set(['none', 'orbit', 'rays', 'stars', 'wave', 'ribbon', 'grid'])
const HEX = /^#[0-9a-fA-F]{6}$/

export function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize)
  if (value && typeof value === 'object') {
    const out = {}
    for (const key of Object.keys(value).sort()) out[key] = canonicalize(value[key])
    return out
  }
  return value
}

export function sha256Hex(input) {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex')
}

function cleanText(v, max) {
  return String(v ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .trim()
    .slice(0, max)
}

function cleanColor(v, fallback) {
  const s = String(v ?? '').trim()
  return HEX.test(s) ? s.toLowerCase() : fallback
}

/** 从评论正文中提取投稿 JSON；没有标记的普通评论一律忽略。 */
export function parseSubmission(body) {
  if (typeof body !== 'string') return { kind: 'ignore' }
  const idx = body.indexOf(SUBMISSION_MARKER)
  if (idx < 0) return { kind: 'ignore' }
  const rest = body.slice(idx + SUBMISSION_MARKER.length).trim()
  const fenced = rest.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const rawJson = (fenced ? fenced[1] : rest).trim()
  if (!rawJson) return { kind: 'invalid', errors: ['投稿正文为空'] }
  if (rawJson.length > MAX_COMMENT_JSON_CHARS) {
    return { kind: 'invalid', errors: [`投稿内容过大（${rawJson.length} 字符，上限 ${MAX_COMMENT_JSON_CHARS}）`] }
  }
  let parsed
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    return { kind: 'invalid', errors: ['投稿内容不是合法 JSON'] }
  }
  return { kind: 'submission', raw: parsed }
}

/**
 * 校验并规范化投稿，生成不可变 ledger 记录。
 * GitHub 登录名和评论时间由事件传入，绝不信任投稿 JSON 里的作者/时间字段。
 */
export function validateSubmission(raw, { login, issueNumber, commentId, createdAt, now = new Date() } = {}) {
  const errors = []
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['投稿必须是 JSON 对象'] }
  }
  if (raw.schema !== SCHEMA_VERSION) errors.push(`schema 必须为 ${SCHEMA_VERSION}`)
  const box = raw.box
  if (!box || typeof box !== 'object' || Array.isArray(box)) {
    return { ok: false, errors: [...errors, '缺少 box 对象'] }
  }

  const title = cleanText(box.title, 60)
  if (!title) errors.push('title 不能为空')
  const description = cleanText(box.description, 180)
  const language = cleanText(box.language, 20) || 'zh-CN'
  const country = cleanText(box.country, 40) || '未知坐标'

  const d = box.design && typeof box.design === 'object' && !Array.isArray(box.design) ? box.design : {}
  const base = cleanColor(d.base, '#14253f')
  const accent = cleanColor(d.accent, '#ffb86b')
  const pattern = PATTERNS.has(d.pattern) ? d.pattern : 'orbit'
  const doodleRaw = typeof d.doodle === 'string' ? d.doodle : ''
  if (doodleRaw && (!doodleRaw.startsWith('data:image/png;base64,') || doodleRaw.length > MAX_DOODLE_CHARS)) {
    errors.push(`涂鸦仅支持不超过 ${MAX_DOODLE_CHARS} 字符的 PNG dataURL；请去掉涂鸦后再投稿`)
  }
  const design = { base, accent, pattern, doodle: doodleRaw }

  const rawContents = Array.isArray(box.contents) ? box.contents : []
  if (rawContents.length < 1 || rawContents.length > 3) errors.push('contents 必须包含 1–3 张纸条')
  const contents = rawContents.slice(0, 3).map((c, i) => {
    const item = c && typeof c === 'object' && !Array.isArray(c) ? c : {}
    const cardTitle = cleanText(item.title, 48)
    if (!cardTitle) errors.push(`contents[${i}].title 不能为空`)
    const colors = Array.isArray(item.colors) ? item.colors : []
    return {
      title: cardTitle,
      body: cleanText(item.body, 1200),
      hint: cleanText(item.hint, 100),
      colors: [cleanColor(colors[0], '#1e3a5f'), cleanColor(colors[1], '#ffb86b')],
    }
  })

  if (!login || !/^[A-Za-z0-9-]{1,39}$/.test(login)) errors.push('缺少合法的 GitHub 投稿账号')
  if (errors.length) return { ok: false, errors }

  const core = { title, description, language, country, design, contents }
  const contentHash = sha256Hex(JSON.stringify(canonicalize(core)))
  const id = `gbb_${contentHash.slice(0, 24)}`
  const publishedAt = now instanceof Date ? now.toISOString() : new Date(now).toISOString()
  const record = {
    schema: SCHEMA_VERSION,
    id,
    contentHash,
    ...core,
    author: { id: `gh:${login}`, name: login, country },
    createdAt: createdAt || publishedAt,
    publishedAt,
    submittedBy: {
      login,
      issueNumber,
      commentId: String(commentId ?? ''),
    },
    review: {
      decision: 'approved',
      policyVersion: 'community-2026.12',
      summary: '提交者本地审核通过；GitHub 入口完成结构、去重与限频校验。',
      model: 'local-client+gate',
    },
  }
  return { ok: true, record, core, contentHash, id }
}

/** 依据已有 ledger 记录检查同一账号的投稿频率。 */
export function checkRateLimit(records, login, at = new Date(), { maxPerHour = 3, maxPerDay = 10 } = {}) {
  const nowMs = at instanceof Date ? at.getTime() : new Date(at).getTime()
  const hourAgo = nowMs - 3600 * 1000
  const dayAgo = nowMs - 24 * 3600 * 1000
  let lastHour = 0
  let lastDay = 0
  for (const record of records) {
    if (record?.submittedBy?.login !== login) continue
    const t = Date.parse(record.createdAt || record.publishedAt || '')
    if (!Number.isFinite(t)) continue
    if (t >= hourAgo && t <= nowMs + 5 * 60 * 1000) lastHour += 1
    if (t >= dayAgo && t <= nowMs + 5 * 60 * 1000) lastDay += 1
  }
  if (lastHour >= maxPerHour) return { ok: false, reason: `每小时最多投稿 ${maxPerHour} 条，请稍后再试` }
  if (lastDay >= maxPerDay) return { ok: false, reason: `每天最多投稿 ${maxPerDay} 条，请明天再来` }
  return { ok: true }
}