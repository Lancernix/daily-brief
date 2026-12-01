/**
 * 生成一份真实样本数据，供过滤器 / 渲染器离线开发调试。
 * 用法：node scripts/dump-fixture.mjs
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { collectAll } from '../src/sources/index.mjs'

const root = new URL('..', import.meta.url).pathname
const config = JSON.parse(readFileSync(join(root, 'config/brief.json'), 'utf8'))

const { bundle, failed } = await collectAll(config.boards)
const payload = {
  generatedAt: new Date().toISOString(),
  boards: bundle,
  failed,
}
mkdirSync(join(root, 'fixtures'), { recursive: true })
writeFileSync(join(root, 'fixtures/sample.json'), JSON.stringify(payload, null, 2))

const total = bundle.reduce((n, b) => n + b.items.length, 0)
console.log(`OK 榜单:${bundle.length} 条目:${total} 失败:${failed.length}`)
if (failed.length) {
  for (const f of failed) console.log(`  ✗ ${f.board.key}: ${f.error}`)
}
process.exit(0)
