/**
 * 数据契约（所有数据源 / 过滤器 / 渲染器都必须遵守）
 *
 * NormalizedItem = {
 *   id:        string   稳定唯一 ID，格式 `${board}:${hash8(title)}`
 *   board:     string   榜单 key，如 'zhihu'
 *   boardName: string   榜单中文名，如 '知乎热榜'
 *   category:  string   'news' | 'tech' | 'finance' | 'sports'
 *   lang:      string   'zh' | 'en'，由源声明（不猜）：中文源参与事件聚合，英文源单独成段
 *   rank:      number   在该榜单中的原始排名（从 1 开始）
 *   title:     string   标题，已 trim、去多余空白
 *   desc?:     string   摘要（可为空字符串）
 *   url:       string   原文链接，必须 https
 *   hot?:      number|null  热度数值（用于排序，没有就是 null）
 *   hotText?:  string|null  热度原始展示文案，如 '108万热度'
 *   author?:   string|null
 *   timestamp?: number|null 发布时间戳（ms），未知为 null
 *   pic?:      string|null  缩略图
 *   tags?:     string[]     可选标签
 * }
 *
 * Board = { key, name, category, limit, enabled }
 */

import { createHash } from 'node:crypto'

const WS = /\s+/g

export function clean(text) {
  return String(text ?? '')
    .replace(WS, ' ')
    .trim()
}

export function shortHash(input) {
  return createHash('sha1').update(String(input)).digest('hex').slice(0, 8)
}

/**
 * 把任意来源的原始条目规范化为 NormalizedItem。
 * @param {object} raw
 * @param {{key:string,name:string,category:string}} board
 * @param {number} index 从 0 开始的位置，rank = index + 1
 * @returns {object|null} 不合格返回 null
 */
export function normalizeItem(raw, board, index) {
  if (!raw) return null
  const title = clean(raw.title ?? raw.name ?? raw.word)
  const url = String(raw.url ?? raw.link ?? raw.mobileUrl ?? '').trim()
  if (!title || !url) return null
  if (!/^https:\/\//i.test(url)) return null

  return {
    id: `${board.key}:${shortHash(title)}`,
    board: board.key,
    boardName: board.name,
    category: board.category,
    lang: board.lang === 'en' ? 'en' : 'zh',
    rank: index + 1,
    title,
    desc: clean(raw.desc ?? raw.description ?? raw.summary ?? ''),
    url,
    hot: toNumber(raw.hot ?? raw.hotValue ?? raw.heat ?? raw.score),
    hotText: raw.hotText ?? raw.hotValueText ?? null,
    author: raw.author ? clean(raw.author) : null,
    timestamp: toTimestamp(raw.timestamp ?? raw.time ?? raw.pubDate ?? raw.created_at),
    pic: raw.pic ?? raw.cover ?? raw.thumbnail ?? null,
    tags: Array.isArray(raw.tags) ? raw.tags.map(clean) : [],
  }
}

export function toNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value !== 'string') return null
  const text = value.replace(/[,+\s]/g, '')
  const match = text.match(/^(\d+(?:\.\d+)?)(万|亿)?/)
  if (!match) return null
  const base = Number(match[1])
  const unit = match[2]
  if (unit === '万') return Math.round(base * 1e4)
  if (unit === '亿') return Math.round(base * 1e8)
  return Math.round(base)
}

export function toTimestamp(value) {
  if (value == null) return null
  if (typeof value === 'number') return value > 1e12 ? value : value * 1000
  const time = Date.parse(String(value))
  return Number.isNaN(time) ? null : time
}
