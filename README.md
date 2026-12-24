# VeneraNext 漫画源（私有）

适用于 [VeneraNext](https://github.com/CyrilPeng/Venera-Next) 的三个优化/自制漫画源。

| 源 | key | 版本 | 最低 App 版本 | 文件 |
| --- | --- | --- | --- | --- |
| 禁漫天堂 | `jm` | 1.6.0 | 1.17.0 | [scripts/jm.js](scripts/jm.js) |
| Picacg（哔咔） | `picacg` | 1.1.2 | 1.17.0 | [scripts/picacg.js](scripts/picacg.js) |
| Manga18.Club | `manga18club` | 1.1.1 | 1.17.0 | [scripts/manga18club.js](scripts/manga18club.js) |

源列表：[index.json](index.json)（`fileName` 为相对路径）。

## 各源说明

### 禁漫天堂 `scripts/jm.js` v1.6.0

- 基于 venera-configs 的 `jm.js` v1.4.0 更新维护（APP 2.1.14；动态 API 线路 + 图床；`/chapter_view_template` 的 `scramble_id` 图片解密）。
- `ep_` 章节键保持阅读顺序；详情页显示「编号」；`idMatch` / 链接识别。
- 账号登录（`account.login`）、注册入口（`registerWebsite` + 设置里的注册线路）、网络收藏、评论、每日签到。
- 支持 VeneraNext 的 401 `Login expired` 自动重登。

### Picacg `scripts/picacg.js` v1.1.2

- 基于 venera-configs 的 `picacg.js` v1.0.6 + 社区优化 v1.0.7 重构。
- 统一 `_request()`：签名（去掉前导 `/`）、401 并发只重登一次、Error 对象带服务端信息。
- 修复：`loadInfo` 重登后仍抛错、分页死循环、explore 缺 `maxPage`、评论签名 path。
- 章节 key 用站点 `order`；分页并发；详情页「编号」；`idMatch` / link；`onClickTag` 新格式。
- API 地址自动检测 + 回退官方默认；`base_url` 仍可手动填自建反代。
- 设置项已精简（移除无用的 App 版本设置）。

### Manga18.Club `scripts/manga18club.js` v1.1.1

- 整站受 Cloudflare 挑战保护（含图片 CDN）：在 VeneraNext 错误页点「验证」用内置 WebView 通过后自动保存 `cf_clearance` 并重试；过期后再点一次。
- 内容页为 HTML 抓取；另有 `/search`（JSON 自动补全）与 `/api/comments`（评论 JSON）。
- 探索（最新 / 最多浏览）、搜索、分类（含 41 个标签 + 排序）、详情、章节图片（`slides_p_path` base64 解码）、评论（只读）。
- 登录：`account.login`（POST `/checkLogin`）+ 推荐的 `account.loginWithWebview`（登录页带 Google reCAPTCHA）。
- 收藏：`/item_bookmark`、`/item_unbookmark`、`/bookmarks`，带 CSRF。
- 章节 key 统一 `ep_` 前缀（修复数字 id 章节被 JS 引擎排到最前的乱序问题）。

## 在 VeneraNext 中使用

1. 打开 VeneraNext → 漫画源 → **添加来源** → 选择本机文件（或粘贴内容）→ 选 `scripts/xxx.js` → **安装漫画源**。
2. 三个源的 `key` 分别是 `jm` / `picacg` / `manga18club`；若之前装过同名 key 的源，安装会覆盖更新。
3. 本仓库是 **Private**：`raw.githubusercontent.com` 的链接需要凭据，VeneraNext 不能直接在线订阅本仓库的 `index.json`。
   要在线订阅时，请把仓库改为 Public（之后可用 `https://raw.githubusercontent.com/MoXN03/venera-sources/main/index.json` 作为源仓库地址），
   或者继续用本地文件导入。

### 首次使用提示

- **禁漫**：启动时会后台刷新域名/图床；登录在账号页用账号密码（已实测）。设置里可切换 API 线路 / 图片分流 / 注册线路。
- **哔咔**：登录用账号密码（已实测）；API 地址启动时自动探测。若线路抽风可在设置里把 `base_url` 改为自建反代。
- **Manga18**：第一次加载会报 Cloudflare 验证 → 点「验证」→ 内置 WebView 过挑战 → 自动重试；
  登录在账号页点「Login with webview」在网页里登录（有 reCAPTCHA），也可试账号密码表单；图片也要先过 CF 验证。

## 版本约定

- `key` 与各源脚本内一致，不要改动，否则历史/收藏不会继承。
- 修改源后请同步更新 `scripts/*.js` 的 `version` 与 `index.json` 里的 `version`（三段式）。

## 来源与致谢

- 禁漫 / 哔咔：derived from [venera-app/venera-configs](https://github.com/venera-app/venera-configs)（jm.js v1.4.0、picacg.js v1.0.6），按 VeneraNext API 重构并修复多个问题。
- Manga18.Club：参考了 [keiyoushi/extensions-source](https://github.com/keiyoushi/extensions-source) 的 `lib-multisrc/manga18` 对站点 HTML 结构的理解，独立实现为 VeneraNext JS 源。
- 参考文档：VeneraNext `doc/api/comic_source.zh.md` / `js.zh.md`。
