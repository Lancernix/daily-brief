/**
 * CLI：node src/index.mjs [--quiet]
 * 逻辑都在 src/build.mjs，这里只负责打印。
 */

import { buildBrief } from './build.mjs'

const quiet = process.argv.includes('--quiet')

try {
  const { digest, outFile, seconds, pruned } = await buildBrief()
  const { stats } = digest

  if (quiet) {
    console.log(`${digest.date} ${digest.weekday} · ${stats.kept} 条 · ${seconds.toFixed(1)}s`)
  } else {
    console.log('')
    console.log(`📰 每日速递 ${digest.date} ${digest.weekday}`)
    console.log(
      `   ${stats.boards} 个榜单 → 抓取 ${stats.fetched}${stats.stale > 0 ? ` → 过期 ${stats.stale}` : ''} → 屏蔽 ${stats.blocked} → 合并 ${stats.deduped} → 留下 ${stats.kept}`,
    )
    if (stats.stale > 0 && Array.isArray(stats.staleBoards) && stats.staleBoards.length) {
      console.log(`   ⚠ 供旧闻：${stats.staleBoards.join('、')}（超过 ${stats.maxAgeHours ?? 48} 小时的已丢弃）`)
    }
    for (const section of digest.sections) {
      const boards = new Map()
      for (const item of section.items) {
        boards.set(item.boardName, (boards.get(item.boardName) ?? 0) + 1)
      }
      const detail = [...boards].map(([k, v]) => `${k} ${v}`).join(' / ')
      console.log(
        `   ${section.label.padEnd(4, '　')} ${String(section.items.length).padStart(2)} 条   ${detail}`,
      )
    }
    if (stats.failedBoards.length) {
      console.log(`   ⚠️  失败榜单：${stats.failedBoards.join(', ')}`)
    }
    console.log(`   ⏱  ${seconds.toFixed(1)}s${pruned ? ` · 清理归档 ${pruned} 份` : ''}`)
    console.log(`   → ${outFile}`)
    console.log('')
  }
  // dailyhot-api 会在进程里留一个服务的句柄，必须显式退出
  process.exit(0)
} catch (err) {
  console.error('❌ 生成失败：', err)
  process.exit(1)
}
