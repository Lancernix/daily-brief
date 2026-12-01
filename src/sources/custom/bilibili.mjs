/**
 * B 站全站排行榜（热门）。
 * 公开接口 ranking/v2，带 Referer 即可，不需要 wbi 签名。
 */
import { fetchJson } from './_shared.mjs'

const ENDPOINT = 'https://api.bilibili.com/x/web-interface/ranking/v2?rid=0&type=all'

export async function fetchBoard() {
  const json = await fetchJson(ENDPOINT, {
    referer: 'https://www.bilibili.com/ranking/all',
    'user-agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36',
  })
  if (json?.code !== 0) throw new Error(`B站接口返回 code=${json?.code} ${json?.message ?? ''}`)

  const list = json?.data?.list
  if (!Array.isArray(list)) throw new Error('B站返回结构异常：data.list 不是数组')

  const items = list
    .filter((video) => video?.bvid && video?.title)
    .map((video) => ({
      title: String(video.title).trim(),
      url: `https://www.bilibili.com/video/${video.bvid}`,
      desc: String(video.desc ?? '').trim(),
      author: video.owner?.name ?? null,
      pic: video.pic ? String(video.pic).replace(/^http:\/\//, 'https://') : null,
      hot: Number(video.stat?.view) || null,
      hotText: Number(video.stat?.view) ? `${Number(video.stat.view)} 播放` : null,
      timestamp: video.pubdate ? Number(video.pubdate) * 1000 : null,
    }))

  if (items.length < 10) throw new Error(`B站只解析出 ${items.length} 条`)
  return items
}
