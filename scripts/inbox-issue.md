这里是《全球盲盒》唯一投稿入口，**请不要再新建 Issue**（其他 Issue 会被自动关闭）。

### 投稿格式

客户端会按下面的格式自动向本 Issue 添加评论：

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

### 规则

- 只有带 `<!-- qqmh:submission:v1 -->` 标记的评论会被处理，普通评论会被忽略。
- 通过校验的盒子会被追加写入 `feed` 分支的 `ledger/`，写入后作者不可撤回、不可删除。
- 处理完成后，投稿评论会自动折叠，超过 24 小时的折叠评论会被自动清理；已入库的盒子不受影响。
- 同一 GitHub 账号每小时最多 3 条、每天最多 10 条，账号需注册满 7 天。
- 违规内容由开发者通过 Actions → Moderate a box 屏蔽或删除，并自动同步到所有客户端。

### 开发者处置（仅仓库所有者）

也可以在 Issue #1 下直接评论指令（只有仓库所有者评论会被执行，评论处理后自动折叠）：

````markdown
<!-- qqmh:moderate:v1 -->
```json
{"schema":1,"action":"block","boxId":"gbb_xxxxxxxxxxxxxxxxxxxxxxxx","reason":"原因"}
```
````

`action` 可选 `block`（保留凭证并隐藏）、`unblock`（恢复显示）、`delete`（删除 ledger 并留永久墓碑，防止重投）。

客户端读取地址：`https://raw.githubusercontent.com/huiyu9144/global-blind-box-community/feed/index.json`