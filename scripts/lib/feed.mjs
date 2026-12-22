// 从 append-only ledger 构建静态 feed：index.json + 16 个分片。
import fs from 'node:fs'
import path from 'node:path'
import { canonicalize, sha256Hex } from './schema.mjs'

const LETTERS = '0123456789abcdef'

export function readLedger(feedDir) {
  const dir = path.join(feedDir, 'ledger')
  if (!fs.existsSync(dir)) return []
  const files = fs.readdirSync(dir).filter((name) => name.endsWith('.json')).sort()
  const records = []
  const seen = new Set()
  for (const file of files) {
    const full = path.join(dir, file)
    const record = JSON.parse(fs.readFileSync(full, 'utf8'))
    if (!record || typeof record.id !== 'string' || !/^gbb_[0-9a-f]{24}$/.test(record.id)) {
      throw new Error(`ledger 文件损坏：${file}`)
    }
    if (`${record.id}.json` !== file) throw new Error(`ledger 文件名与 id 不一致：${file}`)
    if (seen.has(record.id)) throw new Error(`ledger 出现重复 id：${record.id}`)
    seen.add(record.id)
    records.push(record)
  }
  return records
}

export function readBlocklist(feedDir) {
  const file = path.join(feedDir, 'blocklist.json')
  const base = { version: 1, blockedIds: [], blockedHashes: [], blockedAuthors: [] }
  if (!fs.existsSync(file)) return base
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  const uniq = (arr) => [...new Set(Array.isArray(arr) ? arr.map(String) : [])].sort()
  return {
    version: 1,
    blockedIds: uniq(raw?.blockedIds),
    blockedHashes: uniq(raw?.blockedHashes),
    blockedAuthors: uniq(raw?.blockedAuthors),
  }
}

export function isBlocked(record, blocklist) {
  return (
    blocklist.blockedIds.includes(record.id) ||
    blocklist.blockedHashes.includes(record.contentHash) ||
    blocklist.blockedAuthors.includes(record?.submittedBy?.login || '')
  )
}

function shardKey(record) {
  const ch = String(record.contentHash || record.id.replace(/^gbb_/, ''))[0]
  return LETTERS.includes(ch) ? ch : '0'
}

function writeIfChanged(file, content) {
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === content) return false
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content, 'utf8')
  return true
}

/**
 * 构建并写入 index.json / shards/*.json。
 * ledger 只读，任何情况下都不会改动或删除 ledger 文件。
 */
export function buildFeed(feedDir, { now = new Date(), dryRun = false } = {}) {
  const records = readLedger(feedDir).sort((a, b) => a.id.localeCompare(b.id))
  const blocklist = readBlocklist(feedDir)
  const visible = records.filter((r) => !isBlocked(r, blocklist))

  const grouped = new Map()
  for (const record of visible) {
    const key = shardKey(record)
    if (!grouped.has(key)) grouped.set(key, [])
    grouped.get(key).push(record)
  }

  const shardFiles = []
  for (const key of [...grouped.keys()].sort()) {
    const list = grouped.get(key)
    const content = JSON.stringify(list, null, 2) + '\n'
    const rel = `shards/${key}.json`
    shardFiles.push({
      id: key,
      path: rel,
      count: list.length,
      sha256: sha256Hex(content),
      content,
    })
  }

  const revision = sha256Hex(
    JSON.stringify(
      canonicalize({
        ledger: records.map((r) => ({ id: r.id, contentHash: r.contentHash, publishedAt: r.publishedAt })),
        blocklist,
      }),
    ),
  )

  const index = {
    schema: 1,
    repository: process.env.GITHUB_REPOSITORY || 'huiyu9144/global-blind-box-community',
    branch: 'feed',
    revision,
    generatedAt: now instanceof Date ? now.toISOString() : new Date(now).toISOString(),
    count: visible.length,
    blockedCount: records.length - visible.length,
    shards: shardFiles.map(({ id, path: p, count, sha256 }) => ({ id, path: p, count, sha256 })),
  }

  const indexFile = path.join(feedDir, 'index.json')
  const shardDir = path.join(feedDir, 'shards')
  let prev = null
  try {
    if (fs.existsSync(indexFile)) prev = JSON.parse(fs.readFileSync(indexFile, 'utf8'))
  } catch {
    prev = null
  }

  const existingShardNames = fs.existsSync(shardDir)
    ? fs.readdirSync(shardDir).filter((n) => n.endsWith('.json'))
    : []
  const wantedNames = new Set(shardFiles.map((f) => `${f.id}.json`))
  const staleShards = existingShardNames.filter((n) => !wantedNames.has(n))
  const sameShards = shardFiles.every((f) => {
    const abs = path.join(feedDir, f.path)
    return fs.existsSync(abs) && fs.readFileSync(abs, 'utf8') === f.content
  })
  const sameRevision = prev?.revision === revision && prev?.count === index.count && sameShards && staleShards.length === 0

  if (sameRevision) {
    index.generatedAt = prev.generatedAt || index.generatedAt
    if (!dryRun) writeIfChanged(indexFile, JSON.stringify(index, null, 2) + '\n')
    return { changed: false, index, records: records.length, visible: visible.length, shards: shardFiles.length }
  }

  if (dryRun) {
    return { changed: true, index, records: records.length, visible: visible.length, shards: shardFiles.length, dryRun: true }
  }

  fs.mkdirSync(shardDir, { recursive: true })
  for (const shard of shardFiles) writeIfChanged(path.join(feedDir, shard.path), shard.content)
  for (const stale of staleShards) fs.rmSync(path.join(shardDir, stale), { force: true })
  fs.writeFileSync(indexFile, JSON.stringify(index, null, 2) + '\n', 'utf8')
  return { changed: true, index, records: records.length, visible: visible.length, shards: shardFiles.length }
}