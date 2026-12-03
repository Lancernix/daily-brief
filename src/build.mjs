/**
 * 构建入口：采集 → 过滤 → 渲染 → 落盘。
 * CLI（src/index.mjs）和 Web 服务（src/server）都调这里。
 */

import { readFileSync, writeFileSync, appendFileSync, mkdirSync, existsSync, readdirSync, unlinkSync } from 'node:fs'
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
  // 按日期删，不是按文件个数：断更几天后「保留 30 个文件」会留下很旧的归档
  const cutoff = Date.now() - Number(keepDays) * 86_400_000
  const overflow = readdirSync(dir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.html$/.test(f))
    .filter((f) => {
      const ms = Date.parse(f.replace('.html', ''))
      return Number.isFinite(ms) && ms < cutoff
    })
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

  logBuild({
    at: new Date().toISOString(),
    date: digest.date,
    seconds: Number(((Date.now() - startedAt) / 1000).toFixed(1)),
    kept: digest.stats.kept,
    fetched: digest.stats.fetched,
    deduped: digest.stats.deduped,
    stale: digest.stats.stale,
    boards: digest.stats.boards,
    failed: digest.stats.failedBoards,
  })

  return { digest, outFile, seconds: (Date.now() - startedAt) / 1000, pruned }
}

/**
 * 构建日志落 logs/brief.log，一行一次（JSONL）。
 *
 * 第三方采集库自己的日志已经关掉（见 sources/index.mjs）：它每次都会试连 Redis，
 * 不连上就打 error，几十条噪音里真正有用的一行反而是我们自己的这次汇总。
 */
function logBuild(entry) {
  try {
    const dir = join(ROOT, 'logs')
    mkdirSync(dir, { recursive: true })
    appendFileSync(join(dir, 'brief.log'), JSON.stringify(entry) + '\n')
  } catch {
    // 日志写不进去不该让整次构建失败
  }
}
