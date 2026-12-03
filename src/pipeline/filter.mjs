/**
 * 屏蔽词过滤。
 *
 * 规则（见 SCHEMA.md §3）：
 *   1. 把 `title + ' ' + desc` 拼成文本；
 *   2. 按 config.block.groups 顺序逐组匹配，组内任一 pattern 命中即算命中该组；
 *   3. 若标题前 30 字命中 config.block.whitelist 任一条（法院判决 / 监管通报 /
 *      上市公司公告 / 论文发表 …），视为强信号语境，**只豁免「标题党」组**。
 *      不能全局短路：早先白名单里有裸的「发布」「通报」，一条八卦标题写上
 *      「发布会」就能绕过所有屏蔽组。
 *   4. 白名单只检查标题开头，避免正文里顺带提一句「监管」就洗白整条；
 *   5. 非法正则只 warn 不抛错。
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
    const title = String(item.title ?? '')
    const text = `${title} ${item.desc ?? ''}`
    // 只看标题开头：强语境词得是这条新闻的主体，不能是正文里捎带的一句
    const strongContext = whitelist.some((re) => re.test(title.slice(0, 30)))

    const hit = groups.find(
      (group) =>
        group.regexes.some((re) => re.test(text)) &&
        // 强语境只豁免标题党：「刚刚，法院判了」是真新闻，不是营销号
        !(strongContext && group.id === 'clickbait'),
    )
    if (hit) {
      blocked.push({ ...item, group: hit.label, groupId: hit.id })
    } else {
      kept.push(item)
    }
  }

  return { kept, blocked }
}
