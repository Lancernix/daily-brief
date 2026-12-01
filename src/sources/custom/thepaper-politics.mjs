/**
 * 澎湃时政：澎湃热榜的时政/国际/军事栏目。
 *
 * 和 thepaper-society 是同一份热榜的两个栏目切片，互不重叠。用切片而不是让两边
 * 都拿整份列表，是因为去重按标题合并——同一条两处都抓会被合成一条、只落在一个
 * 分类里，另一个分类就凭空少一条。
 */
import { fetchThepaperByNodes, POLITICS_NODES } from './_thepaper.mjs'

export async function fetchBoard() {
  return await fetchThepaperByNodes(POLITICS_NODES)
}
