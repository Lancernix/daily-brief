# daily-brief

把一堆热榜聚合成一份自己看的速递页：抓 → 屏蔽 → 跨榜去重 → 按分类配额精选 → 生成静态 HTML。附带一个本地配置台，可以在网页上改分类、开关榜单、调屏蔽规则。

零外部前端依赖，产物是单文件 HTML，直接双击就能看。

## 跑起来

需要 Node 24（仓库带 `.mise.toml`，mise 会自动切版本）。

```bash
pnpm install
pnpm brief          # 生成一次，产出 output/index.html
pnpm start          # 起本地 Web 服务，默认 http://127.0.0.1:4310
```

Web 服务里浏览免登录，`/settings` 需要口令。第一次启动会在终端打印随机口令；也可以用 `BRIEF_PASSWORD=你的口令 pnpm start` 自己指定。口令存在 `config/auth.json`（0600，不进版本库），忘了就删掉重启。

## 数据什么时候更新

**只在生成时抓一次，没有后台轮询。** 上游热榜本身是实时的，但页面是静态快照——不重新生成就不会变。

- 手动：`pnpm brief`，几秒钟
- Web 配置台：点「重新生成」，服务端触发一次构建
- 定时：仓库带 GitHub Actions，每天北京时间 07:00 / 12:00 / 18:00 各抓一次，生成后推到 `site` 分支（见下）

## 部署到 EdgeOne Pages

1. 在腾讯云 EdgeOne 控制台创建 Pages 项目，绑定这个 GitHub 仓库
2. 部署分支选 `site`，构建命令留空，输出目录填 `/`（`site` 分支只有根目录一个 `index.html`）
3. GitHub Actions 每 6 小时把最新页面推到 `site`，EdgeOne 检测到提交后自动重新部署

`master` 存源码，`site` 只存生成的页面，两者不混。想改抓取时间就改 `.github/workflows/daily-brief.yml` 里的 cron（注意那是 UTC，北京时间减 8 小时）。

GitHub 定时任务在高峰期可能延迟 5~30 分钟，属正常现象；也可以在 Actions 页面手动点「Run workflow」立刻抓一次。

每次构建写三份东西：`output/index.html`（最新页面）、`output/latest.json`（结构化数据）、`output/archive/<日期>.html`（按天归档）。

## 数据从哪来

榜单分两类：

- **通用榜**：走 `dailyhot-api`（知乎、微博、36氪、IT之家、掘金、GitHub Trending 等）
- **手写源**：`src/sources/custom/<boardKey>.mjs` 里为反爬或改版失效的站单独写的抓取器

要在网页配置台里开关榜单、改每榜条数、调分类配额，改完直接写回 `config/brief.json`。新增源就照着 `src/sources/custom/` 里现有文件写一个 `fetchBoard()`，再到配置里加一条。

部分源依赖本地代理 `127.0.0.1:7897`（BBC、CNBC 等）。代理没开时这些源会失败，页面上会显示失败原因，不影响其它源。

## 处理管线

```
采集 → 时效过滤（默认丢掉 48 小时前的旧闻）
     → 屏蔽（明星八卦 / 短视频网红 / 标题党，可在配置里单独关）
     → 跨榜去重（标题二元组 Jaccard ≥ 0.62）
     → 按分类配额轮转取条（防单榜刷屏）
     → 渲染
```

所有开关都在 `config/brief.json`：分类顺序和配额、榜单启停、屏蔽正则、去重阈值、时效窗口。代码里没有硬编码分类名。

## 自测

```bash
pnpm test:sources      # 抽查几个数据源
pnpm test:pipeline     # 管线冒烟 + SCHEMA 校验 + 两条回归断言
```

数据结构约定见 `SCHEMA.md`。
