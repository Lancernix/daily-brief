/**
 * 虎扑篮球场（topicId 502）。
 *
 * 虎扑的篮球区不只是一个板块：`bbs.hupu.com/nba` 打开是「篮球场」，即 502，
 * 内容是 [流言板] 官方短讯 + 各队球迷讨论的混合流，按热度排正好当体育新闻用。
 * 比原来的步行街（每天出「上看到的娇妻文学」这种）靠谱得多。
 */
import { fetchHupuBoard } from './_hupu.mjs'

export async function fetchBoard() {
  return await fetchHupuBoard(502, { label: '篮球场' })
}
