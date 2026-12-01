/**
 * 构建入口：采集 → 过滤 → 渲染 → 落盘。
 * CLI（src/index.mjs）和 Web 服务（src/server）都调这里。
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, unlinkSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { collectAll } from './sources/index.mjs'
import { runPipeline } from './pipeline/index.mjs'
import { render } from './render.mjs'

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
export const CONFIG_PATH = join(ROOT, 'config/brief.json')

export function loadConfig() {
  const config = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'))
  if (!Array.isArray(config.boards) || config.boards.length === 0) {
    throw new Error('config/brief.json 里没有可用的 boards')
  }
  return config
}

function pruneArchive(dir, keepDays) {
  if (!existsSync(dir) || !keepDays) return 0
  const files = readdirSync(dir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.html$/.test(f))
    .sort()
  const overflow = files.slice(0, Math.max(0, files.length - keepDays))
  for (const f of overflow) unlinkSync(join(dir, f))
  return overflow.length
}

/**
 * @param {{config?: object, silent?: boolean}} [opts]
 * @returns {Promise<{digest: object, outFile: string, seconds: number, pruned: number}>}
 */
export async function buildBrief(opts = {}) {
  const startedAt = Date.now()
  const config = opts.config ?? loadConfig()

  const { bundle, failed } = await collectAll(config.boards)
  const digest = runPipeline(bundle, config, { failed })
  const html = render(digest, config)

  const outDir = join(ROOT, config.output?.dir ?? 'output')
  const archiveDir = join(outDir, 'archive')
  mkdirSync(archiveDir, { recursive: true })

  const outFile = join(outDir, 'index.html')
  writeFileSync(outFile, html)
  writeFileSync(join(archiveDir, `${digest.date}.html`), html)
  writeFileSync(join(outDir, 'latest.json'), JSON.stringify(digest, null, 2))
  const pruned = pruneArchive(archiveDir, config.output?.keepArchiveDays ?? 30)

  return { digest, outFile, seconds: (Date.now() - startedAt) / 1000, pruned }
}
