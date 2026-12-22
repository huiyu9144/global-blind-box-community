#!/usr/bin/env node
// 定时清理投稿箱里已折叠超过 N 小时的旧评论，保持 Issue 列表干净。
// 权限不足时只记录跳过，不失败；已入库数据在 ledger 中，不受评论删除影响。
const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || ''
const repository = process.env.GITHUB_REPOSITORY || 'huiyu9144/global-blind-box-community'
const issueNumber = Number(process.env.INBOX_ISSUE_NUMBER || '1')
const afterHours = Number(process.env.CLEANUP_AFTER_HOURS || '24')
const keepAuthors = new Set(
  (process.env.KEEP_AUTHORS || 'huiyu9144')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
)

if (!token) {
  console.log('缺少 GITHUB_TOKEN，跳过评论清理')
  process.exit(0)
}
const [owner, repo] = repository.split('/')
const apiBase = process.env.GITHUB_API_BASE || 'https://api.github.com'
const headers = {
  Accept: 'application/vnd.github+json',
  Authorization: `Bearer ${token}`,
  'X-GitHub-Api-Version': '2022-11-28',
  'User-Agent': 'global-blind-box-cleanup',
}

async function graphql(query, variables) {
  const res = await fetch(`${apiBase}/graphql`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  })
  const json = await res.json().catch(() => null)
  if (!res.ok || json?.errors?.length) {
    throw new Error(`GraphQL 失败：${json?.errors?.[0]?.message || `HTTP ${res.status}`}`)
  }
  return json.data
}

async function listMinimized() {
  const result = []
  let cursor = null
  for (let page = 0; page < 20; page += 1) {
    const data = await graphql(
      `query($owner:String!,$repo:String!,$number:Int!,$cursor:String){
        repository(owner:$owner,name:$repo){
          issue(number:$number){
            comments(first:100,after:$cursor){
              nodes{ databaseId isMinimized createdAt author{ login } }
              pageInfo{ hasNextPage endCursor }
            }
          }
        }
      }`,
      { owner, repo, number: issueNumber, cursor },
    )
    const comments = data?.repository?.issue?.comments
    if (!comments) throw new Error('找不到投稿箱 Issue 或无权读取评论')
    for (const node of comments.nodes) {
      if (node?.isMinimized && !keepAuthors.has(node?.author?.login || '')) result.push(node)
    }
    if (!comments.pageInfo?.hasNextPage) break
    cursor = comments.pageInfo.endCursor
  }
  return result
}

async function main() {
  const cutoff = Date.now() - afterHours * 3600 * 1000
  const minimized = await listMinimized()
  const targets = minimized.filter((c) => Number.isFinite(Date.parse(c.createdAt)) && Date.parse(c.createdAt) < cutoff)
  let deleted = 0
  let skipped = 0
  for (const comment of targets) {
    const res = await fetch(`${apiBase}/repos/${owner}/${repo}/issues/comments/${comment.databaseId}`, {
      method: 'DELETE',
      headers,
    })
    if (res.status === 204) deleted += 1
    else {
      skipped += 1
      console.log(`跳过评论 ${comment.databaseId}：HTTP ${res.status}`)
    }
  }
  console.log(JSON.stringify({ minimized: minimized.length, targets: targets.length, deleted, skipped }))
}

main().catch((e) => {
  console.error(`评论清理失败（不影响 feed）：${e?.message || e}`)
})