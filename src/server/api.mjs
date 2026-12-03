/**
 * 配置读写、构建触发、健康检查。供 src/server/index.mjs 调用。
 *
 * 约定：
 * - 只读配置走 loadConfig()（build.mjs），写配置走本文件的 writeConfigAtomic()
 * - 写入前先与旧配置做深合并，`$comment` / `$note` / `$reason` 这类注释字段一律保留
 * - 只允许改白名单字段，且校验失败必须 400 而不是 500
 */

import { readFileSync, writeFileSync, renameSync, existsSync, statSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { randomUUID } from 'node:crypto'

import { ROOT, CONFIG_PATH, buildBrief } from '../build.mjs'

const OUTPUT_DIR = join(ROOT, 'output')
const LATEST_PATH = join(OUTPUT_DIR, 'latest.json')
const CONFIG_DIR = dirname(CONFIG_PATH)

const CATEGORY_FIELDS = ['key', 'label', 'quota', 'enabled']
const BOARD_FIELDS = ['key', 'name', 'category', 'limit', 'enabled']
const CAP_FIELDS = ['total', 'perBoard', 'minPerBoard']
const SERVER_FIELDS = ['port', 'host', 'requireLoginToView', 'sessionDays']

const KEY_RE = /^[a-zA-Z0-9_-]{1,64}$/

/** 生产环境不该把注释字段吐给前端 */
function stripComments(value) {
  if (Array.isArray(value)) return value.map(stripComments)
  if (value && typeof value === 'object') {
    const out = {}
    for (const [key, val] of Object.entries(value)) {
      if (key.startsWith('$')) continue
      out[key] = stripComments(val)
    }
    return out
  }
  return value
}

/** @returns {object} 原始配置（含注释字段） */
export function readConfigRaw() {
  return JSON.parse(readFileSync(CONFIG_PATH, 'utf8'))
}

/**
 * 对外输出用：剥掉所有 `$` 开头的注释字段（SCHEMA 要求），
 * 但给「技术上不可用」的榜单补两个派生字段，供设置页灰化并与「用户自己关掉的」区分：
 *   reason: string     原 `$reason` 的内容
 *   unavailable: true  仅当该榜带 $reason 且 enabled === false
 * 这两个字段是只读产物，PUT 回来也不会写进 config/brief.json（白名单里没有）。
 * @param {object} [raw] 原始配置，不传则读磁盘
 */
export function toPublicConfig(raw = readConfigRaw()) {
  const config = stripComments(raw)
  const noteByKey = new Map(
    (Array.isArray(raw?.boards) ? raw.boards : [])
      .filter((board) => typeof board?.$note === 'string' && board.$note.trim() !== '')
      .map((board) => [board.key, board.$note.trim()]),
  )
  const reasonByKey = new Map(
    (Array.isArray(raw?.boards) ? raw.boards : [])
      .filter((board) => typeof board?.$reason === 'string' && board.$reason.trim() !== '')
      .map((board) => [board.key, board.$reason.trim()]),
  )
  if (Array.isArray(config.boards) && reasonByKey.size > 0) {
    config.boards = config.boards.map((board) => {
      const reason = reasonByKey.get(board.key)
      const note = noteByKey.get(board.key)
      const out = { ...board, ...(note ? { note } : {}) }
      if (!reason || board.enabled !== false) return out
      return { ...out, reason, unavailable: true }
    })
  }
  return config
}

/** GET /api/config 用 */
export function getPublicConfig() {
  return toPublicConfig()
}

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isInteger(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max
}

function isText(value, min, max) {
  return typeof value === 'string' && value.trim().length >= min && value.trim().length <= max
}

/** 按白名单挑字段，未知字段直接丢弃 */
function pick(source, fields) {
  const out = {}
  for (const field of fields) {
    if (source[field] !== undefined) out[field] = source[field]
  }
  return out
}

/**
 * 按 key/id 做 upsert：命中的元素就地覆盖白名单字段（旧对象里的 $note 等保留），
 * 未命中的作为新元素追加，顺序保持旧数组不变。
 *
 * 前端 settings.js 只提交「改过的条目」，所以这里绝不能把数组当成全集来做替换。
 */
function upsertByKey(oldList, patchList, fields, idField = 'key') {
  const result = (Array.isArray(oldList) ? oldList : []).map((item) => ({ ...item }))
  const indexByKey = new Map(result.map((item, index) => [item[idField], index]))

  for (const patchItem of patchList) {
    const index = indexByKey.get(patchItem[idField])
    if (index === undefined) {
      result.push(pick(patchItem, fields))
      indexByKey.set(patchItem[idField], result.length - 1)
    } else {
      result[index] = { ...result[index], ...pick(patchItem, fields) }
    }
  }
  return result
}

/**
 * 校验并合并配置补丁。
 * @param {object} current 磁盘上的旧配置
 * @param {any} patch 请求体
 * @returns {{ok: true, config: object} | {ok: false, error: string}}
 */
export function mergeConfig(current, patch) {
  if (!isObject(patch)) return { ok: false, error: '请求体必须是一个 JSON 对象' }

  const next = { ...current }

  // ── categories ─────────────────────────────────────────────
  let categories = Array.isArray(current.categories) ? current.categories : []
  if (patch.categories !== undefined) {
    if (!Array.isArray(patch.categories) || patch.categories.length === 0) {
      return { ok: false, error: 'categories 必须是非空数组' }
    }
    const seen = new Set()
    for (const [index, item] of patch.categories.entries()) {
      if (!isObject(item)) return { ok: false, error: `categories[${index}] 必须是对象` }
      if (!KEY_RE.test(item.key ?? '')) {
        return { ok: false, error: `categories[${index}].key 不合法（只允许字母、数字、下划线、短横线）` }
      }
      if (seen.has(item.key)) return { ok: false, error: `categories 里 key 重复：${item.key}` }
      seen.add(item.key)
      if (item.label !== undefined && !isText(item.label, 1, 24)) {
        return { ok: false, error: `categories[${index}].label 必须是 1-24 个字符` }
      }
      if (item.quota !== undefined && !isInteger(item.quota, 0, 50)) {
        return { ok: false, error: `categories[${index}].quota 必须是 0-50 的整数` }
      }
      if (item.enabled !== undefined && typeof item.enabled !== 'boolean') {
        return { ok: false, error: `categories[${index}].enabled 必须是布尔值` }
      }
    }
    categories = upsertByKey(categories, patch.categories, CATEGORY_FIELDS)
    for (const [index, item] of categories.entries()) {
      if (!isText(item.label, 1, 24)) {
        return { ok: false, error: `categories[${index}]（${item.key}）缺少 label（新增分类必须带 label）` }
      }
      if (!isInteger(item.quota ?? 0, 0, 50)) {
        return { ok: false, error: `categories[${index}]（${item.key}）的 quota 必须是 0-50 的整数` }
      }
      if (item.enabled !== undefined && typeof item.enabled !== 'boolean') {
        return { ok: false, error: `categories[${index}]（${item.key}）的 enabled 必须是布尔值` }
      }
    }
    next.categories = categories
  }

  // ── boards ─────────────────────────────────────────────────
  const categoryKeys = new Set(categories.map((item) => item.key))
  if (patch.boards !== undefined) {
    if (!Array.isArray(patch.boards) || patch.boards.length === 0) {
      return { ok: false, error: 'boards 必须是非空数组' }
    }
    const seen = new Set()
    for (const [index, item] of patch.boards.entries()) {
      if (!isObject(item)) return { ok: false, error: `boards[${index}] 必须是对象` }
      if (!KEY_RE.test(item.key ?? '')) {
        return { ok: false, error: `boards[${index}].key 不合法` }
      }
      if (seen.has(item.key)) return { ok: false, error: `boards 里 key 重复：${item.key}` }
      seen.add(item.key)
      if (item.name !== undefined && !isText(item.name, 1, 40)) {
        return { ok: false, error: `boards[${index}].name 必须是 1-40 个字符` }
      }
      if (item.category !== undefined && !categoryKeys.has(item.category)) {
        return { ok: false, error: `boards[${index}]（${item.key}）的 category「${item.category}」不存在` }
      }
      if (item.limit !== undefined && !isInteger(item.limit, 0, 50)) {
        return { ok: false, error: `boards[${index}].limit 必须是 0-50 的整数` }
      }
      if (item.enabled !== undefined && typeof item.enabled !== 'boolean') {
        return { ok: false, error: `boards[${index}].enabled 必须是布尔值` }
      }
    }
    const boards = upsertByKey(current.boards, patch.boards, BOARD_FIELDS)
    for (const [index, item] of boards.entries()) {
      if (!isText(item.name, 1, 40)) {
        return { ok: false, error: `boards[${index}]（${item.key}）缺少 name（新增榜单必须带 name）` }
      }
      if (!categoryKeys.has(item.category)) {
        return { ok: false, error: `boards[${index}]（${item.key}）的 category 不存在` }
      }
      if (!isInteger(item.limit ?? 0, 0, 50)) {
        return { ok: false, error: `boards[${index}]（${item.key}）的 limit 必须是 0-50 的整数` }
      }
      if (item.enabled !== undefined && typeof item.enabled !== 'boolean') {
        return { ok: false, error: `boards[${index}]（${item.key}）的 enabled 必须是布尔值` }
      }
    }
    next.boards = boards
  }

  // ── caps ───────────────────────────────────────────────────
  if (patch.caps !== undefined) {
    if (!isObject(patch.caps)) return { ok: false, error: 'caps 必须是对象' }
    for (const [key, value] of Object.entries(patch.caps)) {
      if (!CAP_FIELDS.includes(key)) continue
      if (!isInteger(value, 0, 200)) {
        return { ok: false, error: `caps.${key} 必须是 0-200 的整数` }
      }
    }
    next.caps = { ...current.caps, ...pick(patch.caps, CAP_FIELDS) }
  }

  // ── server ─────────────────────────────────────────────────
  if (patch.server !== undefined) {
    if (!isObject(patch.server)) return { ok: false, error: 'server 必须是对象' }
    const { port, host, requireLoginToView, sessionDays } = patch.server
    if (port !== undefined && !isInteger(port, 1, 65535)) {
      return { ok: false, error: 'server.port 必须是 1-65535 的整数' }
    }
    if (host !== undefined && !isText(host, 1, 255)) {
      return { ok: false, error: 'server.host 必须是 1-255 个字符' }
    }
    if (requireLoginToView !== undefined && typeof requireLoginToView !== 'boolean') {
      return { ok: false, error: 'server.requireLoginToView 必须是布尔值' }
    }
    if (sessionDays !== undefined && !isInteger(sessionDays, 1, 365)) {
      return { ok: false, error: 'server.sessionDays 必须是 1-365 的整数' }
    }
    next.server = { ...current.server, ...pick(patch.server, SERVER_FIELDS) }
  }

  // ── block：只允许改 groups[].enabled ───────────────────────
  if (patch.block !== undefined) {
    if (!isObject(patch.block)) return { ok: false, error: 'block 必须是对象' }
    if (patch.block.groups !== undefined) {
      if (!Array.isArray(patch.block.groups)) {
        return { ok: false, error: 'block.groups 必须是数组' }
      }
      const groups = current.block?.groups ?? []
      const byId = new Map(groups.map((group) => [group.id, group]))
      const enabledById = new Map()
      for (const [index, item] of patch.block.groups.entries()) {
        if (!isObject(item)) return { ok: false, error: `block.groups[${index}] 必须是对象` }
        if (!byId.has(item.id)) {
          return { ok: false, error: `block.groups[${index}] 的 id「${item.id}」不存在` }
        }
        if (item.enabled !== undefined && typeof item.enabled !== 'boolean') {
          return { ok: false, error: `block.groups[${index}].enabled 必须是布尔值` }
        }
        if (item.enabled !== undefined) enabledById.set(item.id, item.enabled)
      }
      next.block = {
        ...current.block,
        groups: groups.map((group) =>
          enabledById.has(group.id) ? { ...group, enabled: enabledById.get(group.id) } : group,
        ),
      }
    }
  }

  return { ok: true, config: next }
}

/** 先写临时文件再 rename，避免写一半被读到 */
export function writeConfigAtomic(config) {
  mkdirSync(CONFIG_DIR, { recursive: true })
  // 固定临时名会被并发写互相覆盖；每个请求一个独立临时文件再 rename
  const tmp = join(CONFIG_DIR, `.brief.${process.pid}.${randomUUID()}.tmp`)
  writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o644 })
  renameSync(tmp, CONFIG_PATH)
}

/**
 * 校验 + 写入。
 * @param {any} patch
 * @returns {{ok: true, config: object} | {ok: false, error: string}}
 */
export function updateConfig(patch) {
  const current = readConfigRaw()
  const result = mergeConfig(current, patch)
  if (!result.ok) return result
  writeConfigAtomic(result.config)
  return { ok: true, config: toPublicConfig(result.config) }
}

/**
 * @returns {{digest: object, mtime: Date, path: string} | null}
 */
export function readLatest() {
  if (!existsSync(LATEST_PATH)) return null
  try {
    const raw = readFileSync(LATEST_PATH, 'utf8')
    return {
      digest: JSON.parse(raw),
      mtime: statSync(LATEST_PATH).mtime,
      path: LATEST_PATH,
    }
  } catch {
    return null
  }
}

let versionCache = null
function appVersion() {
  if (versionCache) return versionCache
  try {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
    versionCache = pkg.version ?? 'unknown'
  } catch {
    versionCache = 'unknown'
  }
  return versionCache
}

/** GET /api/health */
export function getHealth() {
  let config = null
  try {
    config = readConfigRaw()
  } catch {
    /* 配置坏了也要能回健康检查 */
  }
  const latest = readLatest()
  const enabledBoards = (config?.boards ?? []).filter((board) => board.enabled !== false).length

  return {
    ok: true,
    lastBuiltAt: latest?.digest?.generatedAt ?? (latest ? latest.mtime.toISOString() : null),
    boards: latest?.digest?.stats?.boards ?? enabledBoards,
    version: appVersion(),
  }
}

/**
 * 触发一次构建。并发请求共享同一次构建，避免 collectAll 里的内置 API 服务被并发启动。
 * @returns {Promise<{digest: object, seconds: number, pruned: number}>}
 */
let inflight = null
const REFRESH_TIMEOUT_MS = 120_000

export function refresh() {
  if (!inflight) {
    inflight = (async () => {
      let timer
      const timeout = new Promise((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(`构建超时（${REFRESH_TIMEOUT_MS / 1000} 秒），请查看日志`)),
          REFRESH_TIMEOUT_MS,
        )
      })
      try {
        return await Promise.race([buildBrief(), timeout])
      } finally {
        clearTimeout(timer)
      }
    })().finally(() => {
      inflight = null
    })
  }
  return inflight
}
