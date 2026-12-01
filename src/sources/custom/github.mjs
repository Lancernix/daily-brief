/**
 * GitHub Trending —— 官方路由直连 github.com 会超时（本机网络），改走本地代理并自行解析页面。
 */
import { fetchViaProxy, decodeEntities } from './_shared.mjs'

const URL_TRENDING = 'https://github.com/trending?since=daily'

function pick(block, re) {
  const m = block.match(re)
  return m ? m[1].trim() : ''
}

export async function fetchBoard() {
  const html = await fetchViaProxy(URL_TRENDING)
  const blocks = html.split('<article class="Box-row">').slice(1)
  if (!blocks.length) throw new Error('GitHub Trending 页面结构变了：找不到 Box-row')

  const items = []
  for (const block of blocks) {
    const href = pick(block, /<h2[^>]*>[\s\S]*?href="(\/[^"]+)"/)
    if (!href) continue
    const slug = href.replace(/^\//, '')
    const title = slug
    const desc = decodeEntities(
      pick(block, /<p[^>]*class="[^"]*col-9[^"]*"[^>]*>([\s\S]*?)<\/p>/),
    )
    const starsToday = pick(block, /([\d,]+)\s*stars?\s*today/i).replace(/,/g, '')
    const totalStars = pick(block, /href="\/[^"]+\/stargazers"[^>]*>[\s\S]*?([\d,]+)</).replace(/,/g, '')
    const lang = decodeEntities(pick(block, /itemprop="programmingLanguage"[^>]*>([^<]+)</))

    const meta = [lang, totalStars ? `${totalStars} stars` : ''].filter(Boolean).join(' · ')
    items.push({
      title,
      url: `https://github.com/${slug}`,
      desc: desc || meta,
      hot: starsToday ? Number(starsToday) : null,
      hotText: starsToday ? `+${starsToday} stars today` : null,
    })
  }

  if (items.length < 5) throw new Error(`GitHub Trending 只解析出 ${items.length} 条`)
  return items
}
