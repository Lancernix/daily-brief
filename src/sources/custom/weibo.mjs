/**
 * 微博热搜 —— 官方路由 500（直接调 ajax 接口被 403）。
 * 关键：必须先用浏览器 UA 访问 weibo.com 拿到 Cookie，再带 Cookie + Referer 调内部接口。
 */
import { bootstrapCookies, fetchJson, formatHot } from './_shared.mjs'

const HOME = 'https://weibo.com/'
const ENDPOINT = 'https://weibo.com/ajax/side/hotSearch'

export async function fetchBoard() {
  const cookie = await bootstrapCookies(HOME)
  const json = await fetchJson(
    ENDPOINT,
    {
      cookie,
      referer: HOME,
      'x-requested-with': 'XMLHttpRequest',
    },
  )
  if (json?.ok !== 1) throw new Error(`微博接口 ok=${json?.ok}`)

  const list = Array.isArray(json.data?.realtime) ? json.data.realtime : []
  const items = list
    .filter((entry) => entry?.note && !entry.is_ad)
    .sort((a, b) => (a.realpos ?? 999) - (b.realpos ?? 999))
    .map((entry) => {
      const scheme = entry.word_scheme || `#${entry.note}#`
      return {
        title: String(entry.note).trim(),
        url: `https://s.weibo.com/weibo?q=${encodeURIComponent(scheme)}`,
        desc: entry.label_name ? `标签：${entry.label_name}` : '',
        hot: Number(entry.num) || null,
        hotText: formatHot(entry.num),
      }
    })

  if (items.length < 5) throw new Error(`微博热搜只解析出 ${items.length} 条`)
  return items
}
