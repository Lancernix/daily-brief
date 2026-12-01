/**
 * V2EX 热门主题。
 * 官方路由 500；本站直连超时（被墙），走本地代理可正常访问公开 API。
 */
import { fetchViaProxy, decodeEntities } from './_shared.mjs'

const ENDPOINT = 'https://www.v2ex.com/api/topics/hot.json'

export async function fetchBoard() {
  const text = await fetchViaProxy(ENDPOINT)
  let list
  try {
    list = JSON.parse(text)
  } catch {
    throw new Error(`V2EX 返回非 JSON：${text.slice(0, 80)}`)
  }
  if (!Array.isArray(list)) throw new Error('V2EX 返回结构不是数组')

  const items = list
    .filter((topic) => topic?.title && topic?.url)
    .map((topic) => ({
      title: String(topic.title).trim(),
      url: String(topic.url).replace(/^http:\/\//, 'https://'),
      desc: `${decodeEntities(topic.content ?? '').slice(0, 120)}${
        topic.node?.title ? ` · ${topic.node.title}` : ''
      }`.trim(),
      hot: Number(topic.replies) || null,
      hotText: `${topic.replies ?? 0} 回复`,
      timestamp: topic.created ? topic.created * 1000 : null,
      author: topic.member?.username ?? null,
    }))
    .filter((item) => item.url.startsWith('https://'))

  if (items.length < 5) throw new Error(`V2EX 只解析出 ${items.length} 条`)
  return items
}
