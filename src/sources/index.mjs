/**
 * 数据采集层。
 *
 * 策略：优先用本地 `custom/` 目录下为某个榜单手写的 fetcher（上游改版后官方路由失效时补位），
 * 没有手写实现的，走开源 dailyhot-api 的通用路由。
 *
 * 自定义 fetcher 约定：
 *   src/sources/custom/<boardKey>.mjs
 *   export async function fetchBoard(): Promise<RawItem[]>
 *   RawItem 只需含 title + url，其余字段可选（见 src/lib/contract.mjs）。
 */

import { existsSync, mkdirSync, openSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { dirname, join } from 'node:path'
import { normalizeItem } from '../lib/contract.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const CUSTOM_DIR = join(here, 'custom')

export const DEFAULT_PORT = Number(process.env.BRIEF_API_PORT ?? 6688)

let serverStarted = false
let boundPort = null

/** 端口是否已被占用（能连上就算占用，不管是自己人还是别的进程） */
async function isPortBusy(port) {
  try {
    await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(600) })
    return true
  } catch {
    return false
  }
}

/** 从起始端口往后找一个空闲的，避免和常驻的 Web 服务抢 6688 */
async function pickPort(start) {
  for (let port = start; port < start + 8; port++) {
    if (!(await isPortBusy(port))) return port
  }
  throw new Error(`端口 ${start}-${start + 7} 全被占用，无法启动内置采集服务`)
}

/**
 * 启动内置 API 服务（同进程内），重复调用无副作用。
 *
 * 实际的服务跑在一个子进程里（src/sources/hot-api-server.mjs）：这个库会试连 Redis、
 * 把几十条 INFO/ERROR 打到 stdout，混在构建输出里根本看不出哪行是真问题。隔离之后
 * 它的输出进 logs/hot-api.log，主进程只留自己的构建汇总（见 build.mjs）。
 */
export async function ensureApi(port = DEFAULT_PORT) {
  if (serverStarted) return boundPort
  const target = await pickPort(port)
  const script = join(here, 'hot-api-server.mjs')

  const logFile = openLogFile()
  const child = spawn(process.execPath, [script, String(target)], {
    stdio: ['ignore', logFile ?? 'ignore', logFile ?? 'ignore', 'ipc'],
  })
  // 父进程无论怎么退，子进程都跟着走：IPC 断开时它自己 exit，这里再兜一层
  process.once('exit', () => child.kill())
  child.once('error', () => {})
  // 子进程不该把父进程钉在事件循环里——不然一次 CLI 跑完还得手动 process.exit
  child.unref()

  try {
    await waitReady(target)
  } catch (err) {
    // 起不来就收掉子进程，否则重试会再起一个，留下孤儿占用端口
    child.kill()
    throw err
  }
  serverStarted = true
  boundPort = target
  return target
}

/** 子进程日志：logs/hot-api.log。开不了就丢了，不影响采集。 */
function openLogFile() {
  try {
    const dir = join(here, '../../logs')
    mkdirSync(dir, { recursive: true })
    return openSync(join(dir, 'hot-api.log'), 'a')
  } catch {
    return null
  }
}

/** 等子进程把 HTTP 端口挂起来。它要 import 整个库，通常一两秒。 */
async function waitReady(port, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/all`, { signal: AbortSignal.timeout(1000) })
      if (res.ok) return
    } catch {
      // 还没起来，等一下再看
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`内置采集服务 ${timeoutMs}ms 内没起来（端口 ${port}）`)
}

async function fetchFromApi(key, port) {
  const res = await fetch(`http://127.0.0.1:${port}/${key}`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(20_000),
  })
  if (!res.ok) throw new Error(`API ${key} -> HTTP ${res.status}`)
  const json = await res.json()
  const list = Array.isArray(json?.data) ? json.data : []
  return list.map((item) => ({
    title: item.title ?? item.name,
    desc: item.desc ?? item.description ?? '',
    url: item.url ?? item.link ?? item.mobileUrl,
    hot: item.hot ?? item.hotValue ?? null,
    hotText: item.hotValueText ?? null,
    timestamp: item.timestamp ?? item.time ?? null,
    pic: item.cover ?? item.pic ?? null,
    author: item.author ?? null,
  }))
}

async function hasCustom(key) {
  return existsSync(join(CUSTOM_DIR, `${key}.mjs`))
}

async function fetchFromCustom(key) {
  const mod = await import(pathToFileURL(join(CUSTOM_DIR, `${key}.mjs`)).href)
  if (typeof mod.fetchBoard !== 'function') {
    throw new Error(`custom/${key}.mjs 缺少 export fetchBoard`)
  }
  return await mod.fetchBoard()
}

/**
 * 抓一次失败就再试一次：上游偶尔 500/超时（少数派这种带缓存的接口尤其明显），
 * 一次抖动不该让整个分类少一个源。
 */
async function withRetry(fn, times = 2, gapMs = 700) {
  let last
  for (let i = 0; i < times; i += 1) {
    try {
      return await fn()
    } catch (err) {
      last = err
      if (i < times - 1) await new Promise((r) => setTimeout(r, gapMs))
    }
  }
  throw last
}

/**
 * @param {Array<{key:string,name:string,category:string,limit:number,enabled:boolean}>} boards
 * @param {{port?:number}} [opts]
 */
export async function collectAll(boards, opts = {}) {
  const port = opts.port ?? (await ensureApi())
  const enabled = boards.filter((b) => b.enabled !== false)

  const results = await Promise.allSettled(
    enabled.map(async (board) => {
      const raw = await withRetry(async () =>
        (await hasCustom(board.key))
          ? await fetchFromCustom(board.key)
          : await fetchFromApi(board.key, port),
      )

      const items = raw
        .map((r, i) => normalizeItem(r, board, i))
        .filter(Boolean)
        .slice(0, board.limit)
      return { board, items }
    }),
  )

  const bundle = []
  const failed = []
  results.forEach((r, i) => {
    const board = enabled[i]
    if (r.status === 'fulfilled') {
      bundle.push({ board, items: r.value.items })
    } else {
      failed.push({ board, error: String(r.reason?.message ?? r.reason) })
    }
  })

  return { bundle, failed }
}
