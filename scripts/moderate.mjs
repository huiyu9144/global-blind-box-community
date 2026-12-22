#!/usr/bin/env node
// 开发者处置脚本：block（保留凭证并屏蔽）/ unblock（解除屏蔽）/ delete（删除 ledger 并留下永久墓碑）。
// 只能由有仓库写权限的开发者通过 workflow_dispatch 或 Issue #1 所有者指令运行；输入只做白名单校验，不拼接进 shell。
import fs from 'node:fs'
import path from 'node:path'
import { buildFeed, readBlocklist, readLedger } from './lib/feed.mjs'

const BOX_ID = String(process.env.BOX_ID || '').trim()
const ACTION = String(process.env.MOD_ACTION || '').trim()
const REASON = String(process.env.REASON || '').trim().slice(0, 300)
const ACTOR = String(process.env.ACTOR || 'unknown').slice(0, 64)
const FEED_DIR = path.resolve(process.env.FEED_REPO_DIR || process.argv[2] || process.cwd())

const ALLOWED_ACTIONS = new Set(['block', 'unblock', 'delete'])

function fail(message) {
  console.error(`[moderate] ${message}`)
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## 开发者处置失败\n- ${message}\n`, 'utf8')
  }
  process.exit(1)
}

if (!/^gbb_[0-9a-f]{24}$/.test(BOX_ID)) fail('box_id 必须是 gbb_ 加 24 位小写十六进制')
if (!ALLOWED_ACTIONS.has(ACTION)) fail('action 必须是 block / unblock / delete 之一')

const ledgerFile = path.join(FEED_DIR, 'ledger', `${BOX_ID}.json`)
const blocklistFile = path.join(FEED_DIR, 'blocklist.json')
const logFile = path.join(FEED_DIR, 'moderation-log.jsonl')

const ledgerExists = fs.existsSync(ledgerFile)
const before = readBlocklist(FEED_DIR)
const wasBlocked = before.blockedIds.includes(BOX_ID)
if (!ledgerExists && !wasBlocked) fail(`未找到盒子 ${BOX_ID}（ledger 与 blocklist 中都不存在）`)

let blockedIds = new Set(before.blockedIds)
let ledgerRemoved = false

if (ACTION === 'block') {
  blockedIds.add(BOX_ID)
} else if (ACTION === 'delete') {
  // 删除后保留墓碑，防止同一内容被重新投稿后再次出现。
  blockedIds.add(BOX_ID)
  if (ledgerExists) {
    fs.rmSync(ledgerFile)
    ledgerRemoved = true
  }
} else if (ACTION === 'unblock') {
  // delete 留下的墓碑不可解除；否则相同内容可被重新投稿复活。
  if (!ledgerExists) fail(`ledger 已删除，${BOX_ID} 的永久墓碑不可 unblock`)
  blockedIds.delete(BOX_ID)
}

const blocklist = {
  version: 1,
  blockedIds: [...blockedIds].sort(),
  blockedHashes: before.blockedHashes,
  blockedAuthors: before.blockedAuthors,
}
fs.writeFileSync(blocklistFile, JSON.stringify(blocklist, null, 2) + '\n', 'utf8')

const logEntry = {
  at: new Date().toISOString(),
  actor: ACTOR,
  action: ACTION,
  boxId: BOX_ID,
  reason: REASON || null,
  ledgerRemoved,
}
fs.appendFileSync(logFile, JSON.stringify(logEntry) + '\n', 'utf8')

const built = buildFeed(FEED_DIR)
const remaining = readLedger(FEED_DIR).length
const result = {
  action: ACTION,
  boxId: BOX_ID,
  actor: ACTOR,
  ledgerRemoved,
  changed: built.changed,
  revision: built.index.revision,
  visibleCount: built.index.count,
  blockedCount: built.index.blockedCount,
  ledgerCount: remaining,
}
console.log(JSON.stringify(result))
if (process.env.GITHUB_STEP_SUMMARY) {
  const lines = [
    '## 开发者处置结果',
    `- 操作：${ACTION}`,
    `- 盒子：\`${BOX_ID}\``,
    `- 操作者：${ACTOR}`,
    `- 原因：${REASON || '（未填写）'}`,
    `- ledger 文件已删除：${ledgerRemoved ? '是' : '否'}`,
    `- 当前可见盒子：${built.index.count}，屏蔽：${built.index.blockedCount}`,
    `- 新 revision：\`${built.index.revision}\``,
  ]
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n', 'utf8')
}