/**
 * 虎扑原神板块（topicId 706）。抓取逻辑在 _hupu.mjs。
 */
import { fetchHupuBoard } from './_hupu.mjs'

export async function fetchBoard() {
  return await fetchHupuBoard(706, { label: '原神' })
}
