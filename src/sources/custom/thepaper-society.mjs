/**
 * 澎湃社会：从澎湃热榜里按栏目切出社会新闻（现场、突发、上海本地、民生调查）。
 *
 * 以前社会热点只有知乎一家。知乎按热度排、不分栏目，多要几条就是「LPL 大休息时代」
 * 这种跑题条目，所以补源。补的时候先试了综合榜（头条/腾讯/网易），问题在于它们的
 * 时政条目会跟时政分类重复，而中文标题的跨源相似度又合不上，等于同一个事件在页面上
 * 读两遍。澎湃的热榜接口自带栏目字段，用它分流不用猜关键词。
 */
import { fetchThepaperByNodes, SOCIETY_NODES } from './_thepaper.mjs'

export async function fetchBoard() {
  return await fetchThepaperByNodes(SOCIETY_NODES)
}
