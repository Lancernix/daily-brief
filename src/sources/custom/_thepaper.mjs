/**
 * 澎湃热榜通用抓取。
 *
 * 接口返回的每条都带 `nodeInfo`（栏目名 + nodeId），所以同一个热榜可以按栏目切成
 * 互不重叠的两份——时政一份、社会一份。这样做不是为了整洁，是因为跨两个分类
 * 抓同一份列表会出真问题：去重是按标题合并的，同一条「安顺师范生被解聘」在两边
 * 各有一份，合并后只剩一条，而它落在时政桶里排不进前三，社会这边就凭空少一条。
 *
 * 栏目 -> id 的对应（2026-12-01 实测）：
 *   25462 中国政库   时政
 *   122905 大国外交  时政
 *   25429 全球速报   国际
 *   27260 World湃    国际
 *   122903 澎湃世界观 国际深度
 *   137534 国防聚焦   军事
 *   25428 直击现场   社会现场
 *   26913 锋线视频   社会突发
 *   25422 浦江头条   上海本地民生
 *   25489 舆论场     民生调查
 *   27224 澎湃评论   评论（不要）
 *   25432 自贸区连线 财经（不要）
 *   25450 文化课     文化（不要）
 *   25425 绿政公署   环境（不要）
 *
 * 这个文件不会被当成榜单加载（采集层只按 board key 找同名文件）。
 */
import { fetchJson } from './_shared.mjs'

const ENDPOINT = 'https://cache.thepaper.cn/contentapi/wwwIndex/rightSidebar'

/** 时政：政库、外交、国际、军事 */
export const POLITICS_NODES = [25462, 122905, 25429, 27260, 122903, 137534]

/** 社会：现场、突发、本地民生、民生调查 */
export const SOCIETY_NODES = [25428, 26913, 25422, 25489]

/**
 * 按栏目取澎湃热榜。保持接口给的顺序（它本身按热度排过），不做二次排序：
 * 调用方拿到的 rank 就是「热榜第几条」。
 *
 * @param {number[]} nodeIds 要保留的栏目 id
 */
export async function fetchThepaperByNodes(nodeIds) {
  const json = await fetchJson(ENDPOINT, { referer: 'https://www.thepaper.cn/' })
  const list = json?.data?.hotNews ?? []
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error('澎湃热榜返回空列表')
  }
  const keep = new Set(nodeIds.map(Number))
  return list
    .filter((v) => keep.has(Number(v?.nodeInfo?.nodeId)))
    .map((v) => ({
      title: v.name,
      // 外链条目（isOutForward）的 link 才是原文地址
      url:
        v.isOutForward && v.link
          ? v.link
          : `https://www.thepaper.cn/newsDetail_forward_${v.contId}`,
      hot: Number(v.praiseTimes) || null,
      hotText: v.praiseTimes ? `${v.praiseTimes} 赞` : null,
      timestamp: v.pubTimeLong ? Number(v.pubTimeLong) : null,
      desc: '',
    }))
}
