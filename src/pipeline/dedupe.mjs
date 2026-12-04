/**
 * 跨榜去重。
 *
 * 同题判定：标题归一化（全角转半角 / 小写 / 去标点与空格）后取字符二元组，
 * Jaccard 相似度 >= config.dedupe.similarity（默认 0.62）。
 *
 * 保留策略：来源优先级 = config.boards 的数组下标（越小越优先），同优先级比热度。
 * 被合并的条目记进保留项的 alsoOn；同一榜单内的重复只计数、不写 alsoOn
 * （否则会出现「知乎热榜 另有 知乎热榜」这种噪声，也会让多平台共现分虚高）。
 */

/**
 * 全角转半角，并把全角空格换普通空格。
 * @param {string} text
 * @returns {string}
 */
function toHalfWidth(text) {
  return text
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/\u3000/g, ' ')
}

/**
 * 标题归一化：只留字母与数字。
 * @param {string} title
 * @returns {string}
 */
function normalizeTitle(title) {
  return toHalfWidth(String(title ?? ''))
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')
}

/**
 * 字符二元组集合。
 * @param {string} text 已归一化的标题
 * @returns {Set<string>}
 */
function toBigrams(text) {
  const grams = new Set()
  if (!text) return grams
  if (text.length <= 2) {
    grams.add(text)
    return grams
  }
  for (let i = 0; i < text.length - 1; i += 1) {
    grams.add(text.slice(i, i + 2))
  }
  return grams
}

/**
 * 最长公共前缀长度（按归一化后的字符算）。
 * 中文新闻标题的前几个字通常是「主体 + 事件」，前缀相同基本就是同一件事，
 * 但两篇稿子的后半段（省委常委会 / 人大党组）差异很大，Jaccard 会掉到 0.5 以下。
 */
function commonPrefixLength(a, b) {
  const len = Math.min(a.length, b.length)
  let i = 0
  while (i < len && a[i] === b[i]) i += 1
  return i
}

/**
 * Jaccard 相似度。
 * @param {Set<string>} a
 * @param {Set<string>} b
 * @returns {number} 0~1
 */
function jaccard(a, b) {
  if (a.size === 0 || b.size === 0) return a.size === b.size ? 1 : 0
  let intersection = 0
  const [small, large] = a.size <= b.size ? [a, b] : [b, a]
  for (const gram of small) {
    if (large.has(gram)) intersection += 1
  }
  const union = a.size + b.size - intersection
  return union === 0 ? 0 : intersection / union
}

/**
 * @param {object[]} items NormalizedItem 数组
 * @param {object} config config/brief.json 解析结果
 * @returns {{kept: object[], merged: object[]}}
 *   kept 里的条目已带 alsoOn（可能为空数组）；merged 是被合并掉的原始条目
 */
export function dedupeItems(items, config) {
  const threshold = Number(config?.dedupe?.similarity ?? 0.62)
  const boardOrder = new Map((config?.boards ?? []).map((board, index) => [board.key, index]))
  const priorityOf = (board) => (boardOrder.has(board) ? boardOrder.get(board) : Number.MAX_SAFE_INTEGER)

  // 高优先级先落位，保证保留项来自「更权威」的榜
  const ordered = [...(items ?? [])].sort((a, b) => {
    const byBoard = priorityOf(a.board) - priorityOf(b.board)
    if (byBoard !== 0) return byBoard
    const byHot = (b.hot ?? -1) - (a.hot ?? -1)
    if (byHot !== 0) return byHot
    return (a.rank ?? 0) - (b.rank ?? 0)
  })

  const kept = []
  const gramsOf = new Map() // 保留项 -> 二元组，避免把调试字段写进输出
  const normOf = new Map() // 保留项 -> 归一化标题，供前缀判据用
  const merged = []

  for (const item of ordered) {
    const norm = normalizeTitle(item.title)
    const grams = toBigrams(norm)
    const lang = item.lang === 'en' ? 'en' : 'zh'
    // 只跟同语言的条目比：中英标题的字符二元组本来就零重叠，硬比只会白跑；
    // 真正的跨语言合并要翻译，不在这一层做。
    const target = kept.find((candidate) => {
      if ((candidate.lang === 'en' ? 'en' : 'zh') !== lang) return false
      const score = jaccard(gramsOf.get(candidate), grams)
      if (score >= threshold) return true
      /* 同题但后半段分叉：澎湃会为同一起事件发多条通报
         （「沈晓明被查，湖南省委常委会…」和「…省人大常委会党组…」），
         Jaccard 只有 0.47，但前 8 个字符（主体+事件）完全一样。
         只在前缀够长时放宽，避免「习近平会见美国总统」和「…日本首相」被误合。 */
      return score >= 0.45 && commonPrefixLength(normOf.get(candidate), norm) >= 8
    })

    if (!target) {
      const copy = { ...item, alsoOn: [] }
      kept.push(copy)
      gramsOf.set(copy, grams)
      normOf.set(copy, norm)
      continue
    }

    merged.push(item)
    if (item.board === target.board) continue // 同榜重复，只计数

    const exists = target.alsoOn.find((entry) => entry.board === item.board)
    if (exists) {
      exists.rank = Math.min(exists.rank, item.rank ?? exists.rank)
    } else {
      target.alsoOn.push({
        board: item.board,
        boardName: item.boardName,
        rank: item.rank ?? 0,
      })
    }
  }

  kept.sort((a, b) => priorityOf(a.board) - priorityOf(b.board) || (a.rank ?? 0) - (b.rank ?? 0))
  return { kept, merged }
}
