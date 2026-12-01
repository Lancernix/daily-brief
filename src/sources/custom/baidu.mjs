/**
 * 百度热搜 —— 官方 dailyhot-api 的 baidu 路由解析已失效（只返回 1 条），
 * 改走 top.baidu.com 的 JSON 接口，递归收集 word/url 对，不再依赖固定层级。
 */
import { fetchJson, formatHot } from './_shared.mjs'

const ENDPOINT = 'https://top.baidu.com/api/board?platform=wise&tab=realtime'

function collect(node, out) {
  if (Array.isArray(node)) {
    for (const child of node) collect(child, out)
    return
  }
  if (!node || typeof node !== 'object') return
  if (typeof node.word === 'string' && typeof node.url === 'string') out.push(node)
  for (const key of Object.keys(node)) {
    if (key === 'word' || key === 'url') continue
    collect(node[key], out)
  }
}

export async function fetchBoard() {
  const json = await fetchJson(ENDPOINT, { referer: 'https://top.baidu.com/board?tab=realtime' })
  if (!json?.success) throw new Error('百度接口 success=false')

  const raw = []
  collect(json.data, raw)

  const seen = new Set()
  const items = []
  for (const entry of raw) {
    const title = String(entry.word).trim()
    if (!title || seen.has(title)) continue
    seen.add(title)
    const url = String(entry.url).replace(/^http:\/\//, 'https://')
    if (!url.startsWith('https://')) continue
    items.push({
      title,
      url,
      desc: entry.desc ?? entry.abstract ?? '',
      hot: Number(entry.hotScore) || null,
      hotText: formatHot(entry.hotScore),
      pic: entry.img ?? null,
    })
  }

  if (items.length < 5) throw new Error(`百度热搜只解析出 ${items.length} 条，疑似接口结构又变了`)
  return items
}
