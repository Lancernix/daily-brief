/**
 * Product Hunt —— 官方路由 500，改走公开 Atom feed。
 * feed 里没有票数，只有发布时间，所以按发布时间倒序、hot 留空。
 */
import { fetchText, decodeEntities } from './_shared.mjs'

const FEED = 'https://www.producthunt.com/feed'

function pick(xml, tag) {
  const match = xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`))
  return match ? match[1].trim() : ''
}

export async function fetchBoard() {
  const xml = await fetchText(FEED)
  const entries = xml.split('<entry>').slice(1)
  if (entries.length === 0) throw new Error('Product Hunt feed 里没有 entry')

  const items = []
  for (const entry of entries) {
    const title = decodeEntities(pick(entry, 'title'))
    const link = entry.match(/<link[^>]*href="([^"]+)"/)?.[1]
    if (!title || !link) continue
    const url = link.replace(/^http:\/\//, 'https://')
    if (!url.startsWith('https://')) continue

    const published = pick(entry, 'published')
    const content = pick(entry, 'content')
    // content 里第一段 <p> 是产品一句话介绍
    const tagline = decodeEntities(content.split('&lt;/p&gt;')[0] ?? content)

    items.push({
      title,
      url,
      desc: tagline.slice(0, 200),
      timestamp: published ? Date.parse(published) : null,
      hot: null,
      hotText: null,
    })
  }

  if (items.length < 3) throw new Error(`Product Hunt 只解析出 ${items.length} 条`)
  return items.sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0))
}
