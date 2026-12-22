#!/usr/bin/env node
// 解析投稿箱评论里的开发者处置指令，写入 GITHUB_OUTPUT；非指令评论直接忽略。
import fs from 'node:fs'

const body = String(process.env.COMMENT_BODY || '')
const MARKER = '<!-- qqmh:moderate:v1 -->'

function output(values) {
  const file = process.env.GITHUB_OUTPUT
  if (!file) return
  for (const [k, v] of Object.entries(values)) {
    const clean = String(v ?? '').replace(/[\r\n]+/g, ' ').slice(0, 300)
    fs.appendFileSync(file, `${k}=${clean}\n`, 'utf8')
  }
}

if (!body.includes(MARKER)) {
  output({ action: '', box_id: '', reason: '' })
  process.exit(0)
}

try {
  const rest = body.slice(body.indexOf(MARKER) + MARKER.length)
  const m = rest.match(/```json\s*([\s\S]*?)```/i)
  if (!m) throw new Error('缺少 json 代码块')
  const data = JSON.parse(m[1])
  if (data?.schema !== 1) throw new Error('schema 必须为 1')
  const action = String(data.action || '').trim()
  const boxId = String(data.boxId || '').trim()
  const reason = String(data.reason || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 300)
  if (!['block', 'unblock', 'delete'].includes(action)) throw new Error('action 不合法')
  if (!/^gbb_[0-9a-f]{24}$/.test(boxId)) throw new Error('boxId 不合法')
  output({ action, box_id: boxId, reason })
  console.log(`[parse-moderation] action=${action} boxId=${boxId}`)
} catch (e) {
  console.error(`[parse-moderation] 忽略无法解析的处置指令: ${e?.message || e}`)
  output({ action: '', box_id: '', reason: '' })
}