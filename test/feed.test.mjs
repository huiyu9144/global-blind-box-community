import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { checkRateLimit, parseSubmission, validateSubmission, SUBMISSION_MARKER } from '../scripts/lib/schema.mjs'
import { buildFeed, readLedger } from '../scripts/lib/feed.mjs'

function sampleBox(overrides = {}) {
  return {
    title: '深夜拉面摊',
    description: '一碗热汤和一句陌生人的晚安',
    language: 'zh-CN',
    country: '中国',
    design: { base: '#14253f', accent: '#ffb86b', pattern: 'orbit', doodle: '' },
    contents: [
      { title: '纸条一', body: '今天也辛苦了', hint: '来自街角', colors: ['#1e3a5f', '#ffb86b'] },
    ],
    ...overrides,
  }
}

test('parseSubmission 忽略普通评论并解析带标记的 JSON', () => {
  assert.deepEqual(parseSubmission('普通讨论'), { kind: 'ignore' })
  const body = `${SUBMISSION_MARKER}\n\`\`\`json\n${JSON.stringify({ schema: 1, box: sampleBox() })}\n\`\`\``
  const parsed = parseSubmission(body)
  assert.equal(parsed.kind, 'submission')
  assert.equal(parsed.raw.schema, 1)
})

test('validateSubmission 规范化内容并忽略伪造作者与时间', () => {
  const raw = {
    schema: 1,
    box: {
      ...sampleBox({ contents: [] }),
      contents: [
        { id: 'fake', title: '纸条一', body: '今天也辛苦了', hint: '来自街角', image: 'data:image/png;base64,AAAA', colors: ['#1E3A5F', '#FFB86B'] },
      ],
      author: { id: 'fake-admin', name: '管理员' },
      createdAt: '2000-01-01T00:00:00.000Z',
    },
  }
  const result = validateSubmission(raw, {
    login: 'alice',
    issueNumber: 1,
    commentId: 42,
    createdAt: '2026-12-22T10:00:00.000Z',
    now: new Date('2026-12-22T10:01:00.000Z'),
  })
  assert.equal(result.ok, true)
  assert.equal(result.record.author.id, 'gh:alice')
  assert.equal(result.record.author.name, 'alice')
  assert.equal(result.record.createdAt, '2026-12-22T10:00:00.000Z')
  assert.equal(result.record.contents[0].image, undefined)
  assert.equal(result.record.contents[0].id, undefined)
  assert.match(result.id, /^gbb_[0-9a-f]{24}$/)
})

test('validateSubmission 拒绝非法结构、空标题、超大涂鸦与超量纸条', () => {
  const invalid = validateSubmission({ schema: 2, box: {} }, { login: 'alice' })
  assert.equal(invalid.ok, false)

  const bigDoodle = validateSubmission(
    { schema: 1, box: sampleBox({ design: { base: '#14253f', accent: '#ffb86b', pattern: 'orbit', doodle: 'data:image/png;base64,' + 'A'.repeat(13000) } }) },
    { login: 'alice' },
  )
  assert.equal(bigDoodle.ok, false)

  const tooMany = validateSubmission(
    { schema: 1, box: sampleBox({ contents: Array.from({ length: 4 }, (_, i) => ({ title: `纸条${i}`, body: '', hint: '', colors: [] })) }) },
    { login: 'alice' },
  )
  assert.equal(tooMany.ok, false)
})

test('checkRateLimit 按账号统计每小时与每天上限', () => {
  const now = new Date('2026-12-22T12:00:00.000Z')
  const records = Array.from({ length: 3 }, (_, i) => ({
    createdAt: `2026-12-22T11:${10 + i}:00.000Z`,
    submittedBy: { login: 'alice' },
  }))
  assert.equal(checkRateLimit(records, 'alice', now).ok, false)
  assert.equal(checkRateLimit(records, 'bob', now).ok, true)
  assert.equal(checkRateLimit(records.slice(0, 2), 'alice', now).ok, true)
})

test('buildFeed 只追加可见盒子、按内容分片、支持 blocklist 隐藏且重复构建无变更', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqmh-feed-'))
  fs.mkdirSync(path.join(dir, 'ledger'), { recursive: true })
  const now = new Date('2026-12-22T12:00:00.000Z')
  const records = ['alice', 'bob'].map((login, i) =>
    validateSubmission({ schema: 1, box: sampleBox({ title: `盒子${i}`, contents: [{ title: `纸条${i}`, body: 'hello', hint: '', colors: [] }] }) }, {
      login,
      issueNumber: 1,
      commentId: i + 1,
      createdAt: `2026-12-22T1${i}:00:00.000Z`,
      now,
    }).record,
  )
  for (const r of records) fs.writeFileSync(path.join(dir, 'ledger', `${r.id}.json`), JSON.stringify(r, null, 2) + '\n')
  fs.writeFileSync(path.join(dir, 'blocklist.json'), JSON.stringify({ version: 1, blockedIds: [], blockedHashes: [], blockedAuthors: [] }, null, 2))

  const first = buildFeed(dir, { now })
  assert.equal(first.changed, true)
  assert.equal(first.index.count, 2)
  assert.equal(readLedger(dir).length, 2)
  const index = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'))
  assert.equal(index.schema, 1)
  assert.equal(index.shards.reduce((n, s) => n + s.count, 0), 2)
  assert.ok(fs.existsSync(path.join(dir, index.shards[0].path)))

  const second = buildFeed(dir, { now: new Date('2026-12-22T13:00:00.000Z') })
  assert.equal(second.changed, false)
  assert.equal(second.index.generatedAt, index.generatedAt)

  fs.writeFileSync(
    path.join(dir, 'blocklist.json'),
    JSON.stringify({ version: 1, blockedIds: [records[0].id], blockedHashes: [], blockedAuthors: [] }, null, 2),
  )
  const third = buildFeed(dir, { now: new Date('2026-12-22T14:00:00.000Z') })
  assert.equal(third.changed, true)
  assert.equal(third.index.count, 1)
  assert.equal(third.index.blockedCount, 1)
  assert.equal(readLedger(dir).length, 2, 'blocklist 不能删除 ledger 原记录')

  fs.rmSync(dir, { recursive: true, force: true })
})

test('开发者处置：block 保留凭证并隐藏，unblock 恢复，delete 删凭证并留下永久墓碑', () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqmh-mod-'))
  fs.mkdirSync(path.join(dir, 'ledger'), { recursive: true })
  const now = new Date('2026-12-22T12:00:00.000Z')
  const record = validateSubmission(
    { schema: 1, box: sampleBox({ contents: [{ title: '纸条', body: '内容', hint: '', colors: [] }] }) },
    { login: 'alice', issueNumber: 1, commentId: 9, createdAt: '2026-12-22T11:00:00.000Z', now },
  ).record
  fs.writeFileSync(path.join(dir, 'ledger', `${record.id}.json`), JSON.stringify(record, null, 2) + '\n')
  fs.writeFileSync(path.join(dir, 'blocklist.json'), JSON.stringify({ version: 1, blockedIds: [], blockedHashes: [], blockedAuthors: [] }, null, 2))
  buildFeed(dir, { now })

  const runMod = (action) => {
    const res = spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'moderate.mjs')], {
      cwd: repoRoot,
      env: { ...process.env, FEED_REPO_DIR: dir, BOX_ID: record.id, MOD_ACTION: action, REASON: '测试处置', ACTOR: 'huiyu9144' },
      encoding: 'utf8',
    })
    assert.equal(res.status, 0, res.stderr || res.stdout)
    return JSON.parse(res.stdout.trim().split('\n').pop())
  }

  const blocked = runMod('block')
  assert.equal(blocked.visibleCount, 0)
  assert.equal(blocked.blockedCount, 1)
  assert.equal(fs.existsSync(path.join(dir, 'ledger', `${record.id}.json`)), true, 'block 不删除 ledger')
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8')).count, 0)

  const unblocked = runMod('unblock')
  assert.equal(unblocked.visibleCount, 1)
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8')).count, 1)

  const deleted = runMod('delete')
  assert.equal(deleted.ledgerRemoved, true)
  assert.equal(deleted.visibleCount, 0)
  assert.equal(fs.existsSync(path.join(dir, 'ledger', `${record.id}.json`)), false)
  assert.ok(JSON.parse(fs.readFileSync(path.join(dir, 'blocklist.json'), 'utf8')).blockedIds.includes(record.id), 'delete 留下墓碑防止重投')
  const logLines = fs.readFileSync(path.join(dir, 'moderation-log.jsonl'), 'utf8').trim().split('\n')
  assert.equal(logLines.length, 3)
  assert.equal(JSON.parse(logLines[0]).action, 'block')

  const tryUnblock = spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'moderate.mjs')], {
    cwd: repoRoot,
    env: { ...process.env, FEED_REPO_DIR: dir, BOX_ID: record.id, MOD_ACTION: 'unblock', REASON: '尝试解除墓碑', ACTOR: 'huiyu9144' },
    encoding: 'utf8',
  })
  assert.notEqual(tryUnblock.status, 0, 'delete 后 unblock 必须失败')
  assert.ok(JSON.parse(fs.readFileSync(path.join(dir, 'blocklist.json'), 'utf8')).blockedIds.includes(record.id), '墓碑必须保留')

  const outFile = path.join(dir, 'gh-output.txt')
  fs.writeFileSync(outFile, '', 'utf8')
  const parse = spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'parse-moderation-comment.mjs')], {
    cwd: repoRoot,
    env: { ...process.env, GITHUB_OUTPUT: outFile, COMMENT_BODY: '普通评论' },
    encoding: 'utf8',
  })
  assert.equal(parse.status, 0)
  assert.match(fs.readFileSync(outFile, 'utf8'), /action=\n/)
  fs.writeFileSync(outFile, '', 'utf8')
  const parseCmd = spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'parse-moderation-comment.mjs')], {
    cwd: repoRoot,
    env: {
      ...process.env,
      GITHUB_OUTPUT: outFile,
      COMMENT_BODY: `<!-- qqmh:moderate:v1 -->\n\`\`\`json\n{"schema":1,"action":"block","boxId":"${record.id}","reason":"测试"}\n\`\`\``,
    },
    encoding: 'utf8',
  })
  assert.equal(parseCmd.status, 0)
  const outText = fs.readFileSync(outFile, 'utf8')
  assert.match(outText, /action=block/)
  assert.match(outText, new RegExp(`box_id=${record.id}`))

  fs.rmSync(dir, { recursive: true, force: true })
})
