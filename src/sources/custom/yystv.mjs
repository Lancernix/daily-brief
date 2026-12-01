/**
 * 游研社首页文章。
 * dailyhot-api 走的是同一个公开 JSON 接口，这里手写一份避免上游路由改版影响。
 */
import { fetchJson } from './_shared.mjs'

const ENDPOINT = 'https://www.yystv.cn/home/get_home_docs_by_page'

export async function fetchBoard() {
  const json = await fetchJson(ENDPOINT, { referer: 'https://www.yystv.cn/' })
  const list = json?.data
  if (!Array.isArray(list)) throw new Error('游研社返回结构异常：data 不是数组')

  const items = list
    .filter((doc) => doc?.id && doc?.title)
    .map((doc) => ({
      title: String(doc.title).trim(),
      url: `https://www.yystv.cn/p/${doc.id}`,
      desc: String(doc.preface || doc.subtitle || '').trim(),
      author: doc.author || null,
      pic: doc.cover || null,
      // createtime 是「2天前」这类相对文案，无法转成时间戳
      timestamp: null,
      tags: doc.board_data?.board ? [doc.board_data.board] : [],
    }))

  if (items.length < 3) throw new Error(`游研社只解析出 ${items.length} 条`)
  return items
}
