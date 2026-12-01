# 数据流与接口契约

三个模块并行开发，各自只碰自己的目录，**接口以本文为准，任何一方都不得擅自改字段名**。

```
采集 src/sources/index.mjs  ──►  bundle   [{ board, items: NormalizedItem[] }]
                                      │
过滤 src/pipeline/index.mjs  ──►  Digest   （见下）
                                      │
渲染 src/render.mjs          ──►  output/index.html
```

## 1. NormalizedItem（采集层产出）

```ts
{
  id: string          // `${board}:${sha1(title).slice(0,8)}`
  board: string       // 'zhihu'
  boardName: string   // '知乎热榜'
  category: string    // 'news' | 'tech' | 'finance' | 'sports'
  rank: number        // 榜内排名，从 1 开始
  title: string
  desc: string        // 可能为空串
  url: string         // 必须 https
  hot: number | null
  hotText: string | null
  author: string | null
  timestamp: number | null
  pic: string | null
  tags: string[]
}
```

采集层的实现已就绪：`src/sources/index.mjs` 的 `collectAll(boards)` 返回 `{ bundle, failed }`。
某个榜单若在 `src/sources/custom/<key>.mjs` 里存在 `export async function fetchBoard()`，
就用这个手写实现，否则回落到开源 `dailyhot-api` 的通用路由。

## 2. Digest（过滤层产出，渲染层输入）

```ts
{
  generatedAt: string        // ISO 时间
  date: string               // '2026-11-30'
  weekday: string            // '周一'
  sections: Section[]        // 固定顺序 news → tech → finance → sports，空分类不出现
  stats: Stats
}

Section = {
  category: 'news' | 'tech' | 'finance' | 'sports'
  label: string              // '社会热点' | '科技开发' | '财经行业' | '体育游戏'
  items: DigestItem[]        // 已排序，第一个是最值得看的
}

DigestItem = {
  id: string
  title: string
  desc: string
  url: string                // 主来源链接
  board: string              // 主来源榜单 key
  boardName: string          // 主来源榜单中文名
  rank: number               // 主来源榜内排名
  hot: number | null
  hotText: string | null
  timestamp: number | null
  alsoOn: { board: string, boardName: string, rank: number }[]  // 同题的其他来源，可能为空数组
  score: number              // 排序分，仅调试用
}

Stats = {
  fetched: number            // 采集到的原始条数
  blocked: number            // 被屏蔽词丢弃的条数
  deduped: number            // 跨榜同题被合并的条数
  kept: number               // 最终呈现条数
  boards: number             // 成功采集的榜单数
  failedBoards: string[]     // 采集失败的榜单 key
  blockedSamples: { title: string, boardName: string, group: string }[]  // 最多 12 条，用于「被过滤了什么」折叠区
}
```

## 3. 规则要点（过滤层）

- **屏蔽**：`config/brief.json` 的 `block.groups[].patterns` 正序匹配 `title + ' ' + desc`；
  若命中 `block.whitelist` 里的强信号语境则放行（避免把「明星代言被罚」这类真新闻丢掉）。
- **跨榜去重**：标题归一化（去标点空格）后取字符二元组，Jaccard ≥ `dedupe.similarity`（0.62）视为同题；
  保留来源优先级高的那条，其余进 `alsoOn`。
- **配额**：`categoryQuota` 决定每个分类出多少条，总数不超过 `caps.total`；
  分类内按榜单轮转取（每个榜先取第 1 条，再取第 2 条…），避免单一榜单刷屏；
  每个榜至少保证 `caps.minPerBoard` 条（若该榜有货）。
- **排序分**：榜内排名权重 + 热度百分位 + 多平台共现加分（越多平台报说明越重要）。

## 4. 渲染要求

- 单文件、零外部依赖（CSS 内联、字体走系统栈），双击即可打开。
- 浅色暖纸质风格（参考 `claude-code-style-html`），衬线标题，正文可读性优先。
- 一屏半读完 30 条：标题为主，摘要最多一行截断，`alsoOn` 用小标签表示「另有 N 家」。
- 结尾给一行统计：抓了多少 → 屏蔽多少 → 去重多少 → 留了多少。克制感要看得见。

---

# 第二部分：v2 Web 应用（2026-11-30 起）

静态页升级为本地 Web 应用：**浏览免登录**，配置页需要个人口令登录并保持 Cookie。

## 分类体系（全部来自 config.categories，代码里不许写死）

| key | label | 默认配额 | 说明 |
|---|---|---|---|
| politics | 时政要闻 | 6 | 澎湃、腾讯新闻、BBC 中文/World、半岛、头条 |
| society | 社会热点 | 8 | 知乎、微博、百度 |
| business | 财经商业 | 5 | 36氪、FT 中文网、CNBC、BBC 财经 |
| tech | 科技开发 | 7 | IT之家、少数派、GitHub、掘金、V2EX、HN、PH |
| sports | 体育 | 2 | 虎扑、NGA |
| esports | 电竞游戏 | 2 | 游研社、英雄联盟 |
| entertainment | 娱乐 | 0（默认关） | B站热门、豆瓣新片 |

顺序 = 数组顺序；`enabled:false` 的分类整段不出现。

## HTTP 接口

服务默认 `127.0.0.1:4310`（`config.server`）。所有响应 JSON，除页面路由。

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/` | ��开* | 最新一期速递页（`output/index.html` 渲染结果） |
| GET | `/archive/<date>.html` | 公开* | 历史归档 |
| GET | `/login` | 公开 | 登录页 |
| GET | `/settings` | 需登录 | 配置页 |
| POST | `/login` | 公开 | 表单提交口令，成功 302 → `/settings`，失败 302 → `/login?e=1` |
| POST | `/logout` | 公开 | 清 Cookie，302 → `/` |
| GET | `/api/session` | 公开 | `{ authenticated: boolean }` |
| GET | `/api/config` | 公开 | 完整配置（去掉 `$comment`/`$note`/`$reason`，不含任何密钥） |
| PUT | `/api/config` | 需登录 | body 为**部分**配置：`{categories?, boards?, block?, caps?, server?}`；校验后原子写回 `config/brief.json`，返回 `{ ok, config }`；非法值返回 400 + `{ ok:false, error }` |
| POST | `/api/refresh` | 需登录 | 触发一次采集+生成，返回 `{ ok, date, stats }`；失败 500 + error |
| GET | `/api/digest` | 公开 | 最新 Digest JSON（`output/latest.json`） |
| GET | `/api/health` | 公开 | `{ ok, lastBuiltAt, boards, version }` |

`*` 若 `config.server.requireLoginToView = true`，则未登录访问 `/` 也 302 到 `/login`。

### 鉴权
- 口令哈希：`scrypt`，存 `config/auth.json`（`salt`、`hash`、`secret` 三字段，**该文件不进版本库**）。
- 首次启动：若 `config/auth.json` 不存在，用 `process.env.BRIEF_PASSWORD`；没有则随机生成 12 位并在控制台打印一次。
- 会话：HMAC-SHA256 签名的 `brief_session` Cookie（值 `exp.hex`），`HttpOnly; SameSite=Lax; Path=/; Max-Age=sessionDays*86400`。默认保持 30 天。

## 目录归属（并行开发，谁也别越界）

```
src/server/**      服务端（http、路由、鉴权、配置读写）—— server agent
src/web/**         登录页、设置页、共享 CSS/JS —— webui agent
src/sources/custom/** 新增数据源 —— sources agent
src/pipeline/**    我已改为读 config.categories，别再动
src/render.mjs     我负责（移动端 + 分类导航 + 设置入口）
src/build.mjs      我负责（buildBrief() 供 CLI 和 server 共用）
config/brief.json  仅 server 的 PUT /api/config 可写
```

## 约束
- **零新增依赖**：只用 Node 内置模块（`node:http`、`node:crypto`、`node:fs`）。
- 不引入框架（无 Express/Hono）、不引入前端框架（无 React/Vue）、不引入 Tailwind。
- 移动端优先：375px 宽度下不横向滚动，点击热区 ≥ 44px。
