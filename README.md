# 全球盲盒 · 社区数据仓库

这里不是传统后端，而是《全球盲盒》的 **GitHub-only 公共数据层**：

- **本地客户端**负责本地审核与本地次数（不经过云端计数）。
- **GitHub**只负责三件事：接收投稿评论、校验后追加写入账本、聚合生成静态 feed 供所有人读取。

## 数据布局

公共数据都在 `feed` 分支（`main` 只放脚本和 Actions）：

| 路径 | 说明 |
| --- | --- |
| `ledger/<id>.json` | 已发布盒子账本，**只追加、不修改、不删除**（开发者 delete 会删 ledger 并留墓碑） |
| `index.json` | 聚合索引：`revision`、分片列表、分片 sha256 |
| `shards/<0-f>.json` | 按盒子内容哈希首字符分片的可见盒子列表 |
| `blocklist.json` | 维护者专用隐藏名单；客户端不展示被屏蔽盒子 |
| `moderation-log.jsonl` | 开发者 block / unblock / delete 的追加式审计日志 |

客户端读取地址（免登录）：

- `https://raw.githubusercontent.com/huiyu9144/global-blind-box-community/feed/index.json`
- 备用镜像：`https://cdn.jsdelivr.net/gh/huiyu9144/global-blind-box-community@feed/index.json`

## 投稿方式

全仓库只保留 **Issue #1 置顶投稿箱**，投稿 = 在 Issue #1 发一条评论：

````markdown
<!-- qqmh:submission:v1 -->
```json
{
  "schema": 1,
  "box": {
    "title": "标题",
    "description": "一句话简介",
    "language": "zh-CN",
    "country": "中国",
    "design": { "base": "#14253f", "accent": "#ffb86b", "pattern": "orbit", "doodle": "" },
    "contents": [
      { "title": "纸条标题", "body": "纸条正文", "hint": "提示", "colors": ["#1e3a5f", "#ffb86b"] }
    ]
  }
}
```
````

入口规则：

- 只认带 `<!-- qqmh:submission:v1 -->` 标记的评论，普通讨论评论会被忽略。
- 标题 ≤ 60 字、简介 ≤ 180 字、1–3 张纸条、每张正文 ≤ 1200 字；涂鸦仅允许 ≤ 12000 字符的 PNG dataURL。
- 作者强制取 GitHub 登录名，投稿时间强制取评论时间，客户端不能伪造。
- 同一账号每小时最多 3 条、每天最多 10 条；GitHub 账号需注册满 7 天。
- 盒子 ID 为内容哈希前 24 位（`gbb_xxxxxxxxxxxxxxxxxxxxxxxx`），重复内容自动去重。
- 处理完成后评论自动折叠为 Outdated，定时任务会删除超过 24 小时的折叠评论（不会影响 ledger）。

## 自动化流程

| Workflow | 触发 | 作用 |
| --- | --- | --- |
| `ingest-comment.yml` | Issue #1 新评论 | 校验 → 追加 `ledger/<id>.json` → 重建 `index.json` 与分片 → 折叠评论 |
| `publish-feed.yml` | 每小时第 17 分 + 手动 | 仅做整体聚合自愈，无变更不产生提交 |
| `guard-issues.yml` | 新 Issue | 除 #1 外的 Issue 自动说明并关闭 |
| `cleanup-comments.yml` | 每 6 小时 | 删除已折叠超过 24 小时的旧投稿评论 |
| `moderate.yml` | 手动触发（仅仓库写权限者） | 开发者屏蔽 / 解除屏蔽 / 删除盒子并立即重建 feed |
| `moderate-comment.yml` | 仓库所有者在 Issue #1 评论处置指令 | 移动端也能屏蔽 / 解除屏蔽 / 删除并立即重建 feed |
| `bootstrap-inbox.yml` | `main` push / 手动 | 自动创建并置顶唯一投稿 Issue #1 |

## 开发者处置链路（屏蔽 / 删除）

在 GitHub 仓库的 **Actions → Moderate a box → Run workflow** 填写：

- `box_id`：`gbb_...`
- `action`：
  - `block`：加入 `blocklist.json` 屏蔽，ledger 原记录保留，可 `unblock` 恢复。
  - `unblock`：从 `blocklist.json` 移除，若 ledger 还在则盒子恢复可见。
  - `delete`：删除 `ledger/<boxId>.json`，同时把 ID 作为永久墓碑留在 `blocklist.json`，防止同样内容被重新投稿后再次出现。
- `reason`：处置原因，写入追加式审计日志 `moderation-log.jsonl`。

执行后 Action 会立即重建 `index.json` / `shards` 并推送。客户端下次同步（启动时、每小时一次、或用户手动刷新）拿到新 `revision` 后，用最新分片**整体替换**本地社区缓存；被屏蔽/删除的盒子会从所有用户界面消失。运行中的客户端通过本地 SSE `community:updated` 事件立即刷新列表。

> 普通投稿者没有仓库写权限，不能触发该 workflow，也不能直接改 `feed` 分支；只有仓库维护者/协作者可操作。

也可以直接在 Issue #1 下发评论指令（只执行仓库所有者的评论，处理后自动折叠）：

````markdown
<!-- qqmh:moderate:v1 -->
```json
{"schema":1,"action":"delete","boxId":"gbb_xxxxxxxxxxxxxxxxxxxxxxxx","reason":"原因"}
```
````

## 防删除与管理员屏蔽

- 普通用户只有 Issue 评论权限，没有仓库写权限；只有 GitHub Actions 能向 `feed` 分支追加 ledger。
- 写入步骤从 `origin/feed` 重新开始，并且只允许暂存 `A ledger/<boxId>.json` 这一种变更；任何修改或删除已有 ledger 的尝试都会直接失败。
- 作者无法撤回已发布盒子；编辑/删除评论不会改变已写入 ledger 的数据。
- 遇到违规/侵权内容，维护者使用 Actions → Moderate a box 或 Issue #1 评论指令处理；也可手工编辑 `feed` 分支 `blocklist.json`。
- 客户端对社区盒子的点赞/点踩/点彩/举报只保存在本机，不会写 GitHub。

## 本地测试

```bash
node --test test/feed.test.mjs
```

## 当前进度 / 下一步

- [x] 仓库脚手架、schema、append-only ledger 入库脚本
- [x] 静态 feed 聚合脚本与单元测试
- [x] GitHub Actions：投稿入库、每小时聚合、孤立 Issue 收口、旧评论清理
- [x] 开发者处置：block / unblock / delete + 永久墓碑 + 审计日志 + 防重投
- [x] 开发者处置：Issue #1 所有者评论指令
- [x] 客户端接入：读取 feed、合并到首页、移除旧的全库 PAT 快照同步
- [x] 客户端自动刷新（启动 + 每小时 + SSE `community:updated`）与服务端缓存替换
- [x] 客户端社区盒子本机互动（点赞/点踩/点彩/举报本机隐藏，不写 GitHub）
- [x] 真实端到端验证：评论投稿 → Actions 入库 → feed 发布 → 客户端读取
- [ ] 客户端接入：GitHub OAuth Device Flow 发布投稿到 Issue #1
