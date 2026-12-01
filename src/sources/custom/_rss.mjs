/**
 * 通用 RSS / Atom 抓取器（国外源基本都走代理）。
 * 每个具体榜单文件只需给出 feed 地址和可选的条数上限。
 */
import { fetchViaProxy, fetchText, decodeEntities } from './_shared.mjs'

/** 解析 RSS 2.0 与 Atom，返回 {title,url,desc,timestamp}[] */
export function parseFeed(xml) {
  const isAtom = /<feed[\s>]/i.test(xml) && !/<rss[\s>]/i.test(xml)
  const blocks = isAtom ? xml.split('<entry>').slice(1) : xml.split('<item>').slice(1)
  const items = []

  for (const block of blocks) {
    const title = decodeEntities(block.match(/<title[^>]*>([\s\S]*?)<\/title>/)?.[1] ?? '')
    if (!title) continue

    let url = ''
    if (isAtom) {
      url = block.match(/<link[^>]*href="([^"]+)"/)?.[1] ?? ''
    } else {
      url = block.match(/<link[^>]*>([\s\S]*?)<\/link>/)?.[1]?.trim() ?? ''
      if (!url) url = block.match(/<link[^>]*href="([^"]+)"/)?.[1] ?? ''
      if (!url) url = block.match(/<guid[^>]*>([\s\S]*?)<\/guid>/)?.[1]?.trim() ?? ''
    }
    url = decodeEntities(url).replace(/^http:\/\//, 'https://')
    if (!url.startsWith('https://')) continue

    const descRaw =
      block.match(/<description[^>]*>([\s\S]*?)<\/description>/)?.[1] ??
      block.match(/<summary[^>]*>([\s\S]*?)<\/summary>/)?.[1] ??
      block.match(/<content[^>]*>([\s\S]*?)<\/content>/)?.[1] ??
      ''
    const dateRaw =
      block.match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/)?.[1] ??
      block.match(/<published[^>]*>([\s\S]*?)<\/published>/)?.[1] ??
      block.match(/<updated[^>]*>([\s\S]*?)<\/updated>/)?.[1] ??
      ''
    const timestamp = dateRaw ? Date.parse(dateRaw.trim()) : null

    items.push({
      title,
      url,
      desc: decodeEntities(descRaw).slice(0, 200),
      timestamp: Number.isNaN(timestamp) ? null : timestamp,
      hot: null,
      hotText: null,
    })
  }
  return items
}

/**
 * @param {{feed: string, viaProxy?: boolean, limit?: number, minItems?: number}} opts
 */
export function makeRssFetcher({ feed, viaProxy = true, limit = 30, minItems = 3 }) {
  return async function fetchBoard() {
    const xml = viaProxy ? await fetchViaProxy(feed) : await fetchText(feed)
    const items = parseFeed(xml).slice(0, limit)
    if (items.length < minItems) {
      throw new Error(`${feed} 只解析出 ${items.length} 条`)
    }
    return items
  }
}
