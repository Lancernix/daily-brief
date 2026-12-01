/**
 * 虎扑板块通用抓取。
 *
 * 虎扑的板块用数字 topicId 区分（原神 706、篮球场 502），接口按发帖时间倒序、
 * 一页只有 10 条，所以翻三页再按「回复×2 + 亮×3」重排——日报要的是「板块里
 * 今天在聊什么」，不是「最新十贴」。
 *
 * 这个文件不会被当成榜单加载（采集层只按 board key 找同名文件）。
 */
import { fetchJson } from './_shared.mjs'

const PAGES = [1, 2, 3]

/** "18分钟前 / 3小时前 / 刚刚" → 时间戳；认不出来就算了，别编。 */
function timeAgo(text, now = Date.now()) {
  const s = String(text ?? '')
  if (/刚刚/.test(s)) return now
  const m = s.match(/(\d+)\s*(分钟|小时|天)前/)
  if (!m) return null
  const n = Number(m[1])
  const unit = { 分钟: 60_000, 小时: 3_600_000, 天: 86_400_000 }[m[2]]
  return now - n * unit
}

/**
 * 剥掉「[流言板]」这类栏目前缀。
 * 虎扑篮球场九成标题都以它开头，留着每行都重复四个字，纯噪音；
 * 剥完空了就退回原文，别把标题搞没。
 */
function stripTag(title) {
  const bare = title.replace(/^\s*[[［【][^\]］】]{1,8}[\]］】]\s*/, '').trim()
  return bare || title
}

/**
 * @param {number} topicId 虎扑板块数字 id
 * @param {{label?:string, min?:number, exclude?:RegExp}} [opts] label 只用于报错信息；
 *   exclude 用来剔掉板块里的常驻网文（恋爱区的连载帖每期都霸榜，不是八卦）
 */
export async function fetchHupuBoard(topicId, opts = {}) {
  const label = opts.label ?? `topicId ${topicId}`
  const endpoint = (page) =>
    `https://m.hupu.com/api/v2/bbs/topicThreads?topicId=${topicId}&page=${page}`

  const pages = await Promise.all(
    PAGES.map((page) =>
      fetchJson(endpoint(page), { referer: `https://bbs.hupu.com/${topicId}` }).catch(() => null),
    ),
  )

  const seen = new Set()
  const items = []
  for (const json of pages) {
    const list = json?.data?.topicThreads
    if (!Array.isArray(list)) continue
    for (const row of list) {
      const tid = row?.tid
      const rawTitle = String(row?.title ?? '').trim()
      if (!tid || !rawTitle || seen.has(tid)) continue
      if (opts.exclude && opts.exclude.test(rawTitle)) continue
      seen.add(tid)
      const replies = Number(row.replies) || 0
      const recommend = Number(row.recommendNum) || 0
      items.push({
        title: stripTag(rawTitle),
        url: `https://bbs.hupu.com/${tid}.html`,
        desc: String(row.desc ?? '').trim(),
        author: row.username || null,
        hot: replies,
        hotText: replies ? `${replies} 回复` : recommend ? `${recommend} 亮` : null,
        timestamp: timeAgo(row.time),
        // 只在内存里排序用；normalizeItem 不认这个字段，不会进最终数据
        _score: replies * 2 + recommend * 3,
      })
    }
  }

  const min = opts.min ?? 3
  if (items.length < min) throw new Error(`虎扑${label}只解析出 ${items.length} 条`)

  return items
    .sort((a, b) => b._score - a._score)
    .map(({ _score, ...rest }) => rest)
    .slice(0, 20)
}
