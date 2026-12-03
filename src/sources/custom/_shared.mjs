/**
 * 自定义数据源的公共工具。
 * 这个文件不会被当成榜单加载（采集层只按 board key 找同名文件）。
 */

export const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

export const BROWSER_HEADERS = {
  'user-agent': UA,
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
}

export async function fetchText(url, headers = {}, timeout = 15_000) {
  const res = await fetch(url, {
    headers: { ...BROWSER_HEADERS, ...headers },
    signal: AbortSignal.timeout(timeout),
    redirect: 'follow',
  })
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`)
  return await res.text()
}

export async function fetchJson(url, headers = {}, timeout = 15_000) {
  const text = await fetchText(url, { accept: 'application/json', ...headers }, timeout)
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`${url} 返回的不是 JSON（前 80 字符：${text.slice(0, 80)}）`)
  }
}

const ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  '#39': "'",
  '#x27': "'",
  '#x2F': '/',
}

export function decodeEntities(text) {
  return String(text ?? '')
    .replace(/<!\[CDATA\[/g, '')
    .replace(/\]\]>/g, '')
    .replace(/&(#x?[0-9a-fA-F]+|[a-z]+);/g, (m, code) => {
      if (ENTITIES[code]) return ENTITIES[code]
      // 上游页面里一个畸形实体（&#x110000;、&#99999999;）就能让整榜采集抛错，
      // 这里守住范围：超出 Unicode 或落在 surrogate 区间的原样保留。
      const point =
        code.startsWith('#x') || code.startsWith('#X')
          ? parseInt(code.slice(2), 16)
          : code.startsWith('#')
            ? parseInt(code.slice(1), 10)
            : NaN
      if (!Number.isInteger(point) || point < 0 || point > 0x10ffff) return m
      if (point >= 0xd800 && point <= 0xdfff) return m
      try {
        return String.fromCodePoint(point)
      } catch {
        return m
      }
    })
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * 手工跟随重定向并累积 Cookie（Node 的 fetch 没有 cookie jar）。
 * 用于微博这类「先访问首页拿 cookie，再调内部接口」的站点。
 */
export async function bootstrapCookies(url, maxRedirects = 4) {
  const jar = new Map()
  let current = url
  for (let i = 0; i < maxRedirects; i++) {
    const res = await fetch(current, {
      headers: BROWSER_HEADERS,
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    })
    for (const cookie of res.headers.getSetCookie?.() ?? []) {
      const [pair] = cookie.split(';')
      const idx = pair.indexOf('=')
      if (idx > 0) jar.set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim())
    }
    const location = res.headers.get('location')
    if (res.status >= 300 && res.status < 400 && location) {
      current = new URL(location, current).href
      continue
    }
    break
  }
  return [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
}

/** 格式化热度：1234567 -> 123.5万 */
export function formatHot(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return null
  if (n >= 1e8) return `${(n / 1e8).toFixed(1)}亿`
  if (n >= 1e4) return `${(n / 1e4).toFixed(1)}万`
  return String(n)
}

/**
 * 走本地代理抓数据。
 *
 * 部分站点（V2EX 等）在这台机器上直连超时，但系统代理 127.0.0.1:7897 能通。
 * Node 的 fetch 不支持代理（undici 的 dispatcher 无法从内置模块拿到），
 * 所以这里借系统的 curl 转发——curl 是 macOS 自带的，不算新增依赖。
 * 可用环境变量 BRIEF_PROXY 覆盖代理地址，设为空字符串则禁用。
 */
export const PROXY = process.env.BRIEF_PROXY ?? 'http://127.0.0.1:7897'

export async function fetchViaProxy(url, { proxy = PROXY, timeout = 20_000 } = {}) {
  // 空代理 = 直连。GitHub Actions 等海外环境没有本地代理，但能直连这些源；
  // 本机则默认走 127.0.0.1:7897。用 BRIEF_PROXY= 覆盖即可切换。
  if (!proxy) return fetchText(url, {}, timeout)
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const run = promisify(execFile)
  try {
    const { stdout } = await run(
      'curl',
      [
        '-sS',
        '-f',
        '-L',
        '--max-time',
        String(Math.round(timeout / 1000)),
        '-x',
        proxy,
        '-A',
        UA,
        '-H',
        'accept: application/json,text/html;q=0.9,*/*;q=0.8',
        '-H',
        'accept-language: zh-CN,zh;q=0.9,en;q=0.8',
        url,
      ],
      { maxBuffer: 16 * 1024 * 1024 },
    )
    return stdout
  } catch (err) {
    throw new Error(`代理抓取失败 ${url}: ${err.stderr?.trim() || err.message}`)
  }
}
