/**
 * 配额分配 + 排序分。
 *
 * 取条（按分类，见 SCHEMA.md §3）：
 *   - 上限 = categoryQuota[category]，同时不超过 caps.total；
 *   - 分类内按榜单轮转：先每榜取第 1 条，再取第 2 条……避免单榜刷屏；
 *   - 每个榜至少 caps.minPerBoard 条（该榜有货且在配额内时）。
 *
 * 排序分（0~100，仅调试用）：
 *   0.45 × 榜内排名分 + 0.25 × 分类内热度百分位 + 0.30 × 多平台共现分
 *   共现权重刻意给高：多家都报说明是真事。
 */

const WEIGHT_RANK = 0.45
const WEIGHT_HOT = 0.25
const WEIGHT_COOCCUR = 0.3

/**
 * 榜内排名分：第 1 名 1.0，之后每降一名线性衰减 0.08，最低 0.05。
 * @param {number} rank
 * @returns {number}
 */
function rankScore(rank) {
  const value = 1 - (Math.max(1, rank ?? 1) - 1) * 0.08
  return Math.min(1, Math.max(0.05, value))
}

/**
 * 分类内热度百分位（只统计有 hot 的条目）。
 * @param {Array<number|null>} hots 已升序排列
 * @param {number|null} value
 * @returns {number} 0~1
 */
function hotPercentile(hots, value) {
  if (value == null || !Number.isFinite(value) || hots.length === 0) return 0
  let count = 0
  for (const hot of hots) {
    if (hot < value) count += 1
    else break
  }
  return count / hots.length
}

/**
 * 投成 DigestItem，剔除 NormalizedItem 上 SCHEMA 之外的多余字段。
 * @param {object} item
 * @param {number} score
 * @returns {object}
 */
function toDigestItem(item, score) {
  return {
    id: item.id,
    title: item.title,
    desc: item.desc ?? '',
    url: item.url,
    board: item.board,
    boardName: item.boardName,
    lang: item.lang === 'en' ? 'en' : 'zh',
    rank: item.rank,
    hot: item.hot ?? null,
    hotText: item.hotText ?? null,
    timestamp: item.timestamp ?? null,
    alsoOn: (item.alsoOn ?? []).map((entry) => ({
      board: entry.board,
      boardName: entry.boardName,
      rank: entry.rank,
    })),
    score,
  }
}

/**
 * 给一个分类挑条目并打分排序。
 * @param {object[]} items 该分类去重后的全部条目
 * @param {string} category 'news' | 'tech' | 'finance' | 'sports'
 * @param {object} config config/brief.json 解析结果
 * @returns {object[]} DigestItem[]，按 score 降序，长度不超过配额
 */
export function rankCategory(items, category, config) {
  const caps = config?.caps ?? {}
  const totalCap = Number(caps.total ?? Number.MAX_SAFE_INTEGER)
  const quota = Math.max(0, Math.min(Number(config?.categoryQuota?.[category] ?? 0), totalCap))
  const perBoardLimit = Number(caps.perBoard ?? Number.MAX_SAFE_INTEGER)
  const minPerBoard = Math.max(0, Number(caps.minPerBoard ?? 0))

  if (quota === 0 || (items ?? []).length === 0) return []

  // 榜单顺序即来源优先级；不在 config 里的榜追加在后，不丢失
  const boardKeys = []
  for (const board of config?.boards ?? []) {
    if (board.category === category) boardKeys.push(board.key)
  }
  for (const item of items) {
    if (!boardKeys.includes(item.board)) boardKeys.push(item.board)
  }

  const byBoard = new Map()
  for (const key of boardKeys) {
    const pool = items
      .filter((item) => item.board === key)
      .sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0))
    if (pool.length > 0) byBoard.set(key, pool)
  }
  const activeBoards = boardKeys.filter((key) => byBoard.has(key))

  const cursor = new Map(activeBoards.map((key) => [key, 0]))
  const selected = []
  const takeOne = (key) => {
    const pool = byBoard.get(key)
    const index = cursor.get(key) ?? 0
    if (index >= Math.min(pool.length, perBoardLimit)) return false
    selected.push(pool[index])
    cursor.set(key, index + 1)
    return true
  }

  // 轮转取条
  let progressed = true
  while (selected.length < quota && progressed) {
    progressed = false
    for (const key of activeBoards) {
      if (selected.length >= quota) break
      if (takeOne(key)) progressed = true
    }
  }

  // 兜底：轮转结束后仍不满足 minPerBoard 的榜补足（配额允许时）
  if (minPerBoard > 0) {
    for (const key of activeBoards) {
      if (selected.length >= quota) break
      let owned = selected.filter((item) => item.board === key).length
      while (owned < minPerBoard && selected.length < quota && takeOne(key)) owned += 1
    }
  }

  // 打分：热度百分位用该分类全量池子，避免只看入选条目导致刻度漂移
  const hots = items
    .map((item) => item.hot)
    .filter((hot) => typeof hot === 'number' && Number.isFinite(hot))
    .sort((a, b) => a - b)

  return selected
    .map((item) => {
      const coOccur = Math.min(item.alsoOn?.length ?? 0, 3) / 3
      const score =
        100 *
        (WEIGHT_RANK * rankScore(item.rank) +
          WEIGHT_HOT * hotPercentile(hots, item.hot) +
          WEIGHT_COOCCUR * coOccur)
      return toDigestItem(item, Math.round(score * 10) / 10)
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        (a.rank ?? 0) - (b.rank ?? 0) ||
        a.board.localeCompare(b.board),
    )
}
