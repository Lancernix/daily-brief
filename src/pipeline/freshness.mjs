/**
 * 时效过滤：把「今天日报里的十几天前旧闻」挡在门外。
 *
 * 起因是 FT 中文网那条「英伟达董事会不考虑恢复黄仁勋的 CEO 职位」——那条是 15 天前的，
 * 而它的 RSS 从 11 月 16 日起就没再更新过。榜单型接口（热榜、热度榜）天然只给「当下」，
 * RSS 不会：上游停更、CDN 给旧副本、编辑把旧文重新挂上首页，任何一种都会让旧闻原样流进来。
 * 所以这层不能靠源自觉，得在流水线里判。
 *
 * 判定规则：
 *   1. 有发布时间，且比 `caps.maxAgeHours`（默认 48 小时）还老 → 丢；
 *   2. 时间戳在未来（时钟偏差、时区错标）→ 保留，误差不当作过期；
 *   3. 根本没有发布时间（GitHub 趋势、掘金这类接口不给）→ 保留。
 *      这类源本身就是「当前在榜」，砍掉反而误杀；宁可放过，也不要把当天的内容丢掉。
 *
 * 为什么是 48 而不是 24：知乎热榜的 timestamp 是问题创建时间，不是上榜时间。
 * 今天榜上「金正恩抵达北京」那条建于 37 小时前，用 24 小时会把它误杀。
 * 48 小时能挡住「几天前」「半个月前」，又不会误伤隔夜仍在讨论的话题。
 */
export function dropStale(items, { maxAgeHours = 48, now = Date.now() } = {}) {
  const limit = Number(maxAgeHours) * 3_600_000
  const kept = []
  const stale = []

  for (const item of items ?? []) {
    if (!item || !item.title) continue
    const ts = Number(item.timestamp)
    if (!Number.isFinite(ts) || ts <= 0) {
      kept.push({ ...item, ageHours: null })
      continue
    }
    const ageHours = (now - ts) / 3_600_000
    if (limit > 0 && ageHours > maxAgeHours) {
      stale.push({ ...item, ageHours })
    } else {
      kept.push({ ...item, ageHours })
    }
  }

  return { kept, stale }
}
