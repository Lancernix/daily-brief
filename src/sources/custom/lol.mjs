/**
 * 英雄联盟官方公告。
 * 官方「更新公告」列表由腾讯 CMC 内容接口驱动，直接取 JSON 比抓页面稳。
 */
import { fetchJson } from './_shared.mjs'

const ENDPOINT =
  'https://apps.game.qq.com/cmc/zmMcnTargetContentList?r0=json&page=1&num=30&target=24&source=web_pc'

export async function fetchBoard() {
  const json = await fetchJson(ENDPOINT, { referer: 'https://lol.qq.com/' })
  const list = json?.data?.result
  if (!Array.isArray(list)) throw new Error('英雄联盟返回结构异常：data.result 不是数组')

  const items = list
    .filter((row) => row?.iDocID && row?.sTitle)
    .map((row) => {
      const created = Date.parse(String(row.sCreated ?? '').replace(' ', 'T'))
      const hot = Number(row.iTotalPlay)
      return {
        title: String(row.sTitle).trim(),
        url: `https://lol.qq.com/news/detail.shtml?docid=${encodeURIComponent(row.iDocID)}`,
        desc: String(row.sDesc ?? '').trim(),
        author: row.sAuthor || null,
        hot: Number.isFinite(hot) && hot > 0 ? hot : null,
        hotText: Number.isFinite(hot) && hot > 0 ? `${hot} 浏览` : null,
        timestamp: Number.isNaN(created) ? null : created,
        pic: row.sIMG ? `https:${row.sIMG}` : null,
      }
    })

  if (items.length < 5) throw new Error(`英雄联盟只解析出 ${items.length} 条`)
  return items
}
