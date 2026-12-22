#!/usr/bin/env node
// GitHub Actions：解析投稿箱 Issue #1 的新评论 → 校验 → 写入 feed 分支 ledger。
// 只做入口校验与落账，不执行评论内容里的任何代码。
import fs from 'node:fs'
import path from 'node:path'
import { checkRateLimit, parseSubmission, validateSubmission } from './lib/schema.mjs'
import { readBlocklist, readLedger } from './lib/feed.mjs'

function writeOutputs(map) {
  const lines = Object.entries(map).map(([k, v]) => `${k}=${String(v ?? '').replace(/\r?\n/g, ' ')}`)
  const out = process.env.GITHUB_OUTPUT
  if (out) fs.appendFileSync(out, lines.join('\n') + '\n', 'utf8')
  for (const line of lines) console.log(`[output] ${line}`)
}

function finish(status, extra = {}) {
  writeOutputs({ status, box_id: extra.boxId || '', reason: extra.reason || '', errors: (extra.errors || []).join('; ') })
  console.log(`[result] ${status}${extra.reason ? `: ${extra.reason}` : ''}`)
}

async function fetchUser(login, token) {
  const res = await fetch(`https://api.github.com/users/${encodeURIComponent(login)}`, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'global-blind-box-ingest',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  })
  if (!res.ok) throw new Error(`查询 GitHub 用户失败：HTTP ${res.status}`)
  return res.json()
}

async function main() {
  const eventPath = process.env.GITHUB_EVENT_PATH
  if (!eventPath || !fs.existsSync(eventPath)) throw new Error('缺少 GITHUB_EVENT_PATH')
  const event = JSON.parse(fs.readFileSync(eventPath, 'utf8'))
  const inboxIssue = Number(process.env.INBOX_ISSUE_NUMBER || '1')
  const issueNumber = Number(event?.issue?.number || 0)
  if (issueNumber !== inboxIssue) return finish('ignored', { reason: 'not inbox issue' })

  const comment = event?.comment
  const login = String(comment?.user?.login || '')
  if (!comment || !login) return finish('invalid', { reason: 'missing comment author' })
  if (comment.user?.type === 'Bot' || login.endsWith('[bot]')) return finish('ignored', { reason: 'bot comment' })

  const parsed = parseSubmission(comment.body)
  if (parsed.kind === 'ignore') return finish('ignored', { reason: 'no submission marker' })
  if (parsed.kind === 'invalid') return finish('invalid', { reason: parsed.errors.join('; '), errors: parsed.errors })

  const feedDir = process.env.FEED_REPO_DIR || process.cwd()
  const token = process.env.GITHUB_TOKEN || ''
  const now = new Date()

  // 账号年龄门槛：只在真实 GitHub Actions 里强制，避免新号批量刷投稿。
  if (process.env.GITHUB_ACTIONS === 'true') {
    const minDays = Number(process.env.MIN_ACCOUNT_AGE_DAYS || '7')
    let createdAt = comment.user?.created_at
    if (!createdAt) {
      try {
        createdAt = (await fetchUser(login, token)).created_at
      } catch (e) {
        return finish('invalid', { reason: '无法验证 GitHub 账号年龄，请稍后再试', errors: [String(e?.message || e)] })
      }
    }
    const ageDays = (now.getTime() - Date.parse(createdAt)) / 86400000
    if (!Number.isFinite(ageDays) || ageDays < minDays) {
      return finish('invalid', { reason: `GitHub 账号注册需满 ${minDays} 天才能投稿` })
    }
  }

  const validated = validateSubmission(parsed.raw, {
    login,
    issueNumber,
    commentId: comment.id,
    createdAt: comment.created_at || now.toISOString(),
    now,
  })
  if (!validated.ok) return finish('invalid', { reason: validated.errors.join('; '), errors: validated.errors })

  const ledgerDir = path.join(feedDir, 'ledger')
  const ledgerFile = path.join(ledgerDir, `${validated.id}.json`)
  const blocklist = readBlocklist(feedDir)
  if (blocklist.blockedIds.includes(validated.id)) {
    return finish('invalid', { boxId: validated.id, reason: '该盒子已被开发者屏蔽或删除，不能再次投稿' })
  }
  if (blocklist.blockedAuthors.includes(login)) {
    return finish('invalid', { boxId: validated.id, reason: '该 GitHub 账号已被开发者禁止投稿' })
  }
  if (fs.existsSync(ledgerFile)) return finish('duplicate', { boxId: validated.id, reason: 'same box already exists' })

  let existing = []
  try {
    existing = readLedger(feedDir)
  } catch (e) {
    return finish('invalid', { reason: `ledger 读取失败：${e.message}` })
  }
  if (existing.some((r) => r.id === validated.id)) return finish('duplicate', { boxId: validated.id, reason: 'same box already exists' })

  const rate = checkRateLimit(existing, login, now, {
    maxPerHour: Number(process.env.MAX_SUBMISSIONS_PER_HOUR || '3'),
    maxPerDay: Number(process.env.MAX_SUBMISSIONS_PER_DAY || '10'),
  })
  if (!rate.ok) return finish('invalid', { reason: rate.reason })

  fs.mkdirSync(ledgerDir, { recursive: true })
  fs.writeFileSync(ledgerFile, JSON.stringify(validated.record, null, 2) + '\n', 'utf8')
  return finish('accepted', { boxId: validated.id })
}

main().catch((e) => {
  console.error(e)
  finish('error', { reason: String(e?.message || e) })
  process.exitCode = 1
})