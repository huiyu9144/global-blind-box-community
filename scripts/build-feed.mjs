#!/usr/bin/env node
// 从 ledger 重建静态 feed；可独立运行，也被 GitHub Actions 每小时调用做自愈。
import path from 'node:path'
import { buildFeed } from './lib/feed.mjs'

const feedDir = path.resolve(process.argv[2] || process.env.FEED_REPO_DIR || process.cwd())
const result = buildFeed(feedDir)
console.log(
  JSON.stringify({
    changed: result.changed,
    revision: result.index.revision,
    count: result.index.count,
    blockedCount: result.index.blockedCount,
    shards: result.shards,
  }),
)
const summary = process.env.GITHUB_STEP_SUMMARY
if (summary) {
  const lines = [
    '## Feed 构建结果',
    `- 变更：${result.changed ? '是' : '否（已是最新）'}`,
    `- revision：\`${result.index.revision}\``,
    `- 可见盒子：${result.index.count}`,
    `- 屏蔽数量：${result.index.blockedCount}`,
    `- 分片数量：${result.shards}`,
  ]
  // 写 summary 失败不影响主流程
  import('node:fs').then((fs) => fs.appendFileSync(summary, lines.join('\n') + '\n', 'utf8')).catch(() => {})
}