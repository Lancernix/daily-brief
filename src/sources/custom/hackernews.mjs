/**
 * Hacker News Top Stories —— 官方路由 500（上游 502），改走 Firebase 公共 API。
 */
import { fetchViaProxy, formatHot } from './_shared.mjs'

const API = 'https://hacker-news.firebaseio.com/v0'
const TAKE = 30
const CONCURRENCY = 8

/** firebaseio 直连不稳，统一走本地代理 */
async function getJson(url) {
  const text = await fetchViaProxy(url, { timeout: 12_000 })
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(`${url} 返回非 JSON`)
  }
}

async function mapLimit(ids, limit, fn) {
  const result = new Array(ids.length)
  let cursor = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, ids.length) }, async () => {
      while (cursor < ids.length) {
        const index = cursor++
        result[index] = await fn(ids[index], index)
      }
    }),
  )
  return result
}

export async function fetchBoard() {
  const ids = await getJson(`${API}/topstories.json`)
  if (!Array.isArray(ids) || ids.length === 0) throw new Error('HN topstories 为空')

  const details = await mapLimit(ids.slice(0, TAKE), CONCURRENCY, async (id) => {
    try {
      return await getJson(`${API}/item/${id}.json`)
    } catch {
      return null
    }
  })

  const items = details
    .filter((item) => item?.title && !item.deleted && !item.dead)
    .map((item) => ({
      title: item.title,
      url: item.url
        ? String(item.url).replace(/^http:\/\//, 'https://')
        : `https://news.ycombinator.com/item?id=${item.id}`,
      desc: `${item.score ?? 0} points · ${item.descendants ?? 0} comments${
        item.url ? '' : ' · HN 讨论帖'
      }`,
      hot: item.score ?? null,
      hotText: `${formatHot(item.score) ?? 0} points`,
      timestamp: item.time ? item.time * 1000 : null,
      author: item.by ?? null,
    }))
    .filter((item) => item.url.startsWith('https://'))

  if (items.length < 5) throw new Error(`HN 只解析出 ${items.length} 条`)
  return items
}
