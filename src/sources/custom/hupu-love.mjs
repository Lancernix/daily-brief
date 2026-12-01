/**
 * 虎扑恋爱区（topicId 6）。
 *
 * 板块里有个「我与教练的故事·回忆录」连载，每期都能靠回复冲上榜，但那是网文不是八卦，
 * 用 exclude 剔掉。剩下的是真实的情感求助和吐槽，按热度排就是当天最热闹的那几帖。
 */
import { fetchHupuBoard } from './_hupu.mjs'

const SERIAL = /连载|回忆录|第[一二三四五六七八九十\d]+[章回]/

export async function fetchBoard() {
  return await fetchHupuBoard(6, { label: '恋爱区', exclude: SERIAL })
}
