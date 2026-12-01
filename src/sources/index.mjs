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

import { existsSync } from 'node:fs'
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

/** 启动内置 API 服务（同进程内），重复调用无副作用 */
export async function ensureApi(port = DEFAULT_PORT) {
  if (serverStarted) return boundPort
  const target = await pickPort(port)
  const { default: serveHotApi } = await import('dailyhot-api')
  await serveHotApi(target)
  serverStarted = true
  boundPort = target
  return target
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
 * @param {Array<{key:string,name:string,category:string,limit:number,enabled:boolean}>} boards
 * @param {{port?:number}} [opts]
 */
export async function collectAll(boards, opts = {}) {
  const port = opts.port ?? (await ensureApi())
  const enabled = boards.filter((b) => b.enabled !== false)

  const results = await Promise.allSettled(
    enabled.map(async (board) => {
      const raw = (await hasCustom(board.key))
        ? await fetchFromCustom(board.key)
        : await fetchFromApi(board.key, port)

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
