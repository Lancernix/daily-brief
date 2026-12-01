/**
 * 豆瓣电影新片榜。
 * 榜单页只对移动端 UA 友好，且 /chart/ 会 301 到 /chart，fetch 默认跟随重定向。
 */
import { fetchText, decodeEntities } from './_shared.mjs'

const ENDPOINT = 'https://movie.douban.com/chart/'
const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 15_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.0 Mobile/15E148 Safari/604.1'

function firstMatch(text, regex) {
  const match = text.match(regex)
  return match?.[1] ?? ''
}

export async function fetchBoard() {
  const html = await fetchText(ENDPOINT, { 'user-agent': MOBILE_UA, referer: 'https://movie.douban.com/' })

  const blocks = html.split('<tr class="item">').slice(1)
  if (blocks.length === 0) throw new Error('豆瓣新片榜页面结构变了：找不到 tr.item')

  const items = []
  for (const block of blocks) {
    const anchor = firstMatch(block, /<a class="nbg"[^>]*href="([^"]+)"/)
      ? block.slice(0, block.indexOf('</a>') + 4)
      : ''
    const url = firstMatch(anchor, /href="([^"]+)"/)
    const title = decodeEntities(firstMatch(anchor, /title="([^"]*)"/))
    if (!url || !title) continue

    const score = decodeEntities(firstMatch(block, /<span class="rating_nums">([\s\S]*?)<\/span>/))
    const voters = Number(firstMatch(block, /\((\d+)人评价\)/)) || null
    const desc = decodeEntities(firstMatch(block, /<p>([\s\S]*?)<\/p>/))
    const pic = firstMatch(block, /<img[^>]*src="([^"]+)"/)

    items.push({
      title: score ? `【${score}】${title}` : title,
      url: url.replace(/^http:\/\//, 'https://'),
      desc: desc.slice(0, 200),
      hot: voters,
      hotText: voters ? `${voters} 人评价` : null,
      pic: pic ? pic.replace(/^http:\/\//, 'https://') : null,
      timestamp: null,
    })
  }

  if (items.length < 3) throw new Error(`豆瓣新片榜只解析出 ${items.length} 条`)
  return items
}
