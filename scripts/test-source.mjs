/**
 * 逐个验证手写数据源。用法：node scripts/test-source.mjs [boardKey...]
 */
import { readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = join(dirname(fileURLToPath(import.meta.url)), '../src/sources/custom')
const args = process.argv.slice(2)
const keys = args.length
  ? args
  : readdirSync(dir)
      .filter((f) => f.endsWith('.mjs') && !f.startsWith('_'))
      .map((f) => f.replace(/\.mjs$/, ''))

let failed = 0
for (const key of keys) {
  const started = Date.now()
  try {
    const mod = await import(join(dir, `${key}.mjs`))
    const items = await mod.fetchBoard()
    const bad = items.filter((i) => !i.title || !/^https:\/\//.test(i.url ?? ''))
    const seconds = ((Date.now() - started) / 1000).toFixed(1)
    if (bad.length) {
      failed++
      console.log(`${key.padEnd(13)} ✗ ${bad.length}/${items.length} 条缺 title 或 url 非 https`)
    } else {
      console.log(`${key.padEnd(13)} OK ${String(items.length).padStart(3)} 条 ${seconds}s`)
      console.log(`               例: ${items[0].title}`)
      console.log(`                   ${items[0].url}`)
    }
  } catch (err) {
    failed++
    console.log(`${key.padEnd(13)} ✗ ${err.message}`)
  }
}
console.log(failed ? `\n${failed} 个失败` : '\n全部通过')
process.exit(failed ? 1 : 0)
