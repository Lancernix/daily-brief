/**
 * 屏蔽词过滤。
 *
 * 规则（见 SCHEMA.md §3）：
 *   1. 把 `title + ' ' + desc` 拼成文本；
 *   2. 按 config.block.groups 顺序逐组匹配，组内任一 pattern 命中即算命中该组；
 *   3. 若文本命中 config.block.whitelist 任一条（产业 / 公司 / 财报 / 监管 / 政策 / 法院 /
 *      警方 / 通报 / 研究 / 开源 …），视为强信号语境，直接放行；
 *   4. 非法正则只 warn 不抛错。
 */

const COMMENT_PREFIX = '$comment'

/** 跳过 $comment 之类的说明项，避免它们被当成正则 */
function isUsablePattern(pattern) {
  return typeof pattern === 'string' && pattern.trim() !== '' && !pattern.trim().startsWith(COMMENT_PREFIX)
}

/**
 * 编译一组正则；单条写错只警告并跳过。
 * @param {string[]} patterns
 * @param {string} owner 用于 warn 文案
 * @returns {RegExp[]}
 */
function compilePatterns(patterns, owner) {
  const out = []
  for (const pattern of patterns ?? []) {
    if (!isUsablePattern(pattern)) continue
    try {
      out.push(new RegExp(pattern, 'i'))
    } catch (err) {
      console.warn(`[filter] 忽略非法正则（${owner}）: ${pattern} — ${err.message}`)
    }
  }
  return out
}

/**
 * @param {object[]} items NormalizedItem 数组
 * @param {object} config config/brief.json 解析结果
 * @returns {{kept: object[], blocked: Array<object & {group: string, groupId: string}>}}
 *   blocked 里的条目额外带 group（组中文 label）与 groupId，便于统计展示
 */
export function filterItems(items, config) {
  const groups = (config?.block?.groups ?? [])
    .filter((group) => group && group.enabled !== false)
    .map((group) => ({
      id: group.id ?? group.label ?? 'unknown',
      label: group.label ?? group.id ?? '未命名分组',
      regexes: compilePatterns(group.patterns, group.id ?? group.label ?? 'unknown'),
    }))

  const whitelist = compilePatterns(config?.block?.whitelist ?? [], 'whitelist')

  const kept = []
  const blocked = []

  for (const item of items ?? []) {
    const text = `${item.title ?? ''} ${item.desc ?? ''}`

    // 白名单优先：强信号语境放行
    if (whitelist.some((re) => re.test(text))) {
      kept.push(item)
      continue
    }

    const hit = groups.find((group) => group.regexes.some((re) => re.test(text)))
    if (hit) {
      blocked.push({ ...item, group: hit.label, groupId: hit.id })
    } else {
      kept.push(item)
    }
  }

  return { kept, blocked }
}
