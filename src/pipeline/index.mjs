/**
 * 过滤层入口：bundle -> Digest。
 *
 * bundle = [{ board: { key, name, category }, items: NormalizedItem[] }]
 * （采集层 src/sources/index.mjs 的 collectAll 产出的就是这种形状）
 *
 * 流程：拍平 -> 时效过滤 -> 屏蔽词过滤 -> 跨榜去重 -> 分类配额 + 轮转取条 + 打分排序 -> Digest
 */

import { dropStale } from './freshness.mjs'
import { filterItems } from './filter.mjs'
import { dedupeItems } from './dedupe.mjs'
import { rankCategory } from './rank.mjs'

const TIME_ZONE = 'Asia/Shanghai'
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const MAX_BLOCKED_SAMPLES = 12

/** v1 配置的兜底分类（config.categories 缺失时才用） */
const LEGACY_CATEGORIES = [
  { key: 'news', label: '社会热点', quota: 12 },
  { key: 'tech', label: '科技开发', quota: 10 },
  { key: 'finance', label: '财经行业', quota: 4 },
  { key: 'sports', label: '体育游戏', quota: 4 },
]

/**
 * 分类顺序 / 标签 / 配额全部来自 config.categories，
 * 这样加一个「电竞」「娱乐」分类只要改配置，不用动代码。
 * @param {object} config
 * @returns {Array<{key: string, label: string, quota: number}>}
 */
function resolveCategories(config) {
  const configured = Array.isArray(config?.categories) ? config.categories : []
  const source = configured.length ? configured : LEGACY_CATEGORIES
  return source
    .filter((c) => c && c.key && c.enabled !== false)
    .map((c) => ({
      key: c.key,
      label: c.label ?? c.key,
      quota: Number(c.quota ?? config?.categoryQuota?.[c.key] ?? 0),
    }))
}

/**
 * 取北京时间的各个字段。
 * @param {Date} date
 * @returns {{date: string, weekday: string, iso: string}}
 */
function beijingStamp(date) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })
  const parts = Object.fromEntries(
    formatter.formatToParts(date).map((part) => [part.type, part.value]),
  )
  const weekdayIndex = new Date(
    Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)),
  ).getUTCDay()
  const weekday = WEEKDAYS[weekdayIndex]
  const day = `${parts.year}-${parts.month}-${parts.day}`
  return {
    date: day,
    weekday,
    iso: `${day}T${parts.hour}:${parts.minute}:${parts.second}.000+08:00`,
  }
}

/**
 * bundle 兼容三种输入：数组、{ boards }、{ sections }（后者方便把 Digest 再喂一遍做冒烟）。
 * @param {any} bundle
 * @returns {Array<{board: any, items: any[]}>}
 */
function resolveEntries(bundle) {
  if (Array.isArray(bundle)) return bundle
  if (Array.isArray(bundle?.boards)) return bundle.boards
  if (Array.isArray(bundle?.sections)) {
    return bundle.sections.map((section) => ({
      board: { key: section.category, name: section.label, category: section.category },
      items: (section.items ?? []).map((item) => ({ ...item, category: section.category })),
    }))
  }
  return []
}

/**
 * 拍平为带 board / category 的条目数组，供 filter 使用。
 * @param {Array<{board: any, items: any[]}>} entries
 * @param {object} config
 * @returns {object[]}
 */
function flatten(entries, config) {
  const boardByKey = new Map((config?.boards ?? []).map((board) => [board.key, board]))
  const items = []

  for (const entry of entries) {
    const meta = typeof entry?.board === 'string' ? boardByKey.get(entry.board) : entry?.board
    for (const raw of entry?.items ?? []) {
      if (!raw || !raw.title) continue
      items.push({
        ...raw,
        board: raw.board ?? meta?.key,
        boardName: raw.boardName ?? meta?.name,
        category: raw.category ?? meta?.category,
      })
    }
  }

  return items
}

/**
 * 把采集失败列表统一成榜单 key 数组。
 * @param {any} failed
 * @returns {string[]}
 */
function failedKeys(failed) {
  if (!Array.isArray(failed)) return []
  return failed
    .map((entry) => (typeof entry === 'string' ? entry : entry?.board?.key ?? entry?.key))
    .filter((key) => typeof key === 'string' && key !== '')
}

/** 把采集错误收敛成一句人话，别把带 URL 的栈信息糊到页面上 */
function summarizeFailure(error) {
  const text = String(error ?? '')
  if (!text) return '未知原因'
  if (/代理抓取失败|Failed to connect to 127\.0\.0\.1|ECONNREFUSED/.test(text)) {
    return '本地代理未启动或不可达'
  }
  if (/HTTP 4\d{2}|HTTP 5\d{2}/.test(text)) return `源站返回 ${text.match(/HTTP \d{3}/)[0]}`
  if (/timeout|aborted|超时|ETIMEDOUT/i.test(text)) return '请求超时'
  if (/不是 JSON|结构|解析/.test(text)) return '上游返回格式变了'
  return text.replace(/\s+/g, ' ').slice(0, 60)
}

/** 带原因的失败列表，供页面展示；failedBoards 保持 string[] 兼容 */
function failedDetails(failed) {
  if (!Array.isArray(failed)) return []
  return failed
    .map((entry) => {
      const board = typeof entry === 'string' ? null : entry?.board
      const key = typeof entry === 'string' ? entry : board?.key ?? entry?.key
      if (typeof key !== 'string' || key === '') return null
      return {
        key,
        name: board?.name ?? key,
        reason: summarizeFailure(typeof entry === 'string' ? '' : entry?.error),
      }
    })
    .filter(Boolean)
}

/**
 * @param {any} bundle 采集结果（数组或 { boards } / { sections }）
 * @param {object} config config/brief.json 解析结果
 * @param {{failed?: any[], now?: string|number|Date}} [meta] failed 为采集失败列表
 * @returns {object} Digest，结构见 SCHEMA.md §2
 */
export function runPipeline(bundle, config, meta = {}) {
  const entries = resolveEntries(bundle)
  const items = flatten(entries, config)
  const fetched = items.length

  const { kept: fresh, stale } = dropStale(items, {
    maxAgeHours: Number(config?.caps?.maxAgeHours ?? 48),
    now: new Date(meta.now ?? bundle?.generatedAt ?? Date.now()).getTime(),
  })
  const { kept: afterFilter, blocked } = filterItems(fresh, config)
  const { kept: afterDedupe, merged } = dedupeItems(afterFilter, config)

  let budget = Number(config?.caps?.total ?? Number.MAX_SAFE_INTEGER)
  const categories = resolveCategories(config)
  const quotaByCategory = Object.fromEntries(categories.map((c) => [c.key, c.quota]))
  const configForRank = { ...config, categoryQuota: quotaByCategory }

  const sections = []
  for (const category of categories) {
    if (budget <= 0) break
    const pool = afterDedupe.filter((item) => item.category === category.key)
    const ranked = rankCategory(pool, category.key, configForRank).slice(0, Math.max(0, budget))
    if (ranked.length === 0) continue
    budget -= ranked.length
    sections.push({ category: category.key, label: category.label, items: ranked })
  }

  const kept = sections.reduce((sum, section) => sum + section.items.length, 0)
  const stamp = beijingStamp(
    new Date(meta.now ?? bundle?.generatedAt ?? Date.now()),
  )

  return {
    generatedAt: stamp.iso,
    date: stamp.date,
    weekday: stamp.weekday,
    sections,
    stats: {
      fetched,
      stale: stale.length,
      maxAgeHours: Number(config?.caps?.maxAgeHours ?? 48),
      // 哪个榜单在供旧闻：FT 这种 RSS 停更的源，一眼就能看出来
      staleBoards: [...new Set(stale.map((item) => item.boardName ?? item.board))].filter(Boolean),
      blocked: blocked.length,
      deduped: merged.length,
      kept,
      boards: entries.length,
      failedBoards: failedKeys(meta.failed ?? bundle?.failed),
      failedDetails: failedDetails(meta.failed ?? bundle?.failed),
      blockedSamples: blocked.slice(0, MAX_BLOCKED_SAMPLES).map((item) => ({
        title: item.title,
        boardName: item.boardName,
        group: item.group,
      })),
    },
  }
}
