/**
 * 每日速递 Web 服务：路由 + 静态托管 + 启动入口。
 * 只用 node:http / node:fs / node:path / node:url，零依赖。
 *
 * 路由契约见 SCHEMA.md 第二部分，字段名一个都不能改。
 */

import http from 'node:http'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { join, resolve, extname, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

import { ROOT } from '../build.mjs'
import {
  ensureAuth,
  isAuthenticated,
  verifyPassword,
  createSession,
  sessionCookie,
  clearSessionCookie,
} from './auth.mjs'
import {
  getPublicConfig,
  readConfigRaw,
  readLatest,
  updateConfig,
  getHealth,
  refresh,
} from './api.mjs'

const OUTPUT_DIR = join(ROOT, 'output')
const ARCHIVE_DIR = join(OUTPUT_DIR, 'archive')
const WEB_DIR = join(ROOT, 'src', 'web')

const ARCHIVE_RE = /^\/archive\/(\d{4}-\d{2}-\d{2})\.html$/
/** 前端页面直接写 /app.css、/settings.js 这种根路径资源，这里兜住 */
const ROOT_ASSET_RE = /^\/[A-Za-z0-9._-]+\.(?:css|js|mjs|json|svg|png|jpg|jpeg|webp|gif|ico|woff2|woff|txt|map)$/
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
}

const NO_STORE = 'no-store'
const MAX_LOGIN_BODY = 8 * 1024
const MAX_CONFIG_BODY = 512 * 1024

// ────────────────────────────── 小工具 ──────────────────────────────

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': NO_STORE,
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  })
  res.end(body)
}

function sendText(res, status, text, extraHeaders = {}) {
  const body = Buffer.from(text, 'utf8')
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': NO_STORE,
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  })
  res.end(body)
}

function redirect(res, location, extraHeaders = {}) {
  res.writeHead(302, { Location: location, 'Cache-Control': NO_STORE, ...extraHeaders })
  res.end()
}

/**
 * 把文件发出去；文件不存在返回 false，由调用方决定怎么兜底。
 * @param {import('node:http').ServerResponse} res
 * @param {string} filePath
 * @param {{method?: string, cache?: string}} [opts]
 */
function sendFile(res, filePath, opts = {}) {
  let stats
  try {
    stats = statSync(filePath)
  } catch {
    return false
  }
  if (!stats.isFile()) return false

  const type = MIME_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream'
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': stats.size,
    'Cache-Control': opts.cache ?? NO_STORE,
    'X-Content-Type-Options': 'nosniff',
  })

  if (opts.method === 'HEAD') {
    res.end()
    return true
  }

  const stream = createReadStream(filePath)
  stream.on('error', () => {
    if (!res.headersSent) sendText(res, 500, '读取文件失败')
    else res.destroy()
  })
  stream.pipe(res)
  return true
}

/** 拼路径并确认没跑出根目录（第二道闸，第一道是各路由的正则） */
function insideDir(rootDir, relative) {
  const cleaned = relative.replace(/^\/+/, '')
  const full = resolve(rootDir, cleaned)
  if (full !== rootDir && !full.startsWith(rootDir + sep)) return null
  return full
}

/** 读取请求体，超过上限直接 413 */
function readBody(req, limit) {
  return new Promise((resolvePromise, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        // 不能 req.destroy()：socket 直接断开，客户端收到的是连接重置而不是 413
        const err = new Error('请求体过大')
        err.statusCode = 413
        req.pause()
        reject(err)
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolvePromise(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function currentConfig() {
  try {
    return readConfigRaw()
  } catch {
    return null
  }
}

function requireLoginToView() {
  return currentConfig()?.server?.requireLoginToView === true
}

/** 页面路由：未登录且开了 requireLoginToView 时，302 到登录页 */
function pageNeedsAuth(req) {
  return requireLoginToView() && !isAuthenticated(req)
}

function contentNegotiation(req) {
  const type = String(req.headers['content-type'] ?? '')
  return type.split(';')[0].trim().toLowerCase()
}

async function parseBody(req, limit) {
  const raw = await readBody(req, limit)
  const type = contentNegotiation(req)
  if (type === 'application/json') {
    try {
      return JSON.parse(raw)
    } catch {
      const err = new Error('请求体不是合法 JSON')
      err.statusCode = 400
      throw err
    }
  }
  return Object.fromEntries(new URLSearchParams(raw))
}

// ────────────────────────────── 页面 ──────────────────────────────

function handleIndex(req, res) {
  if (pageNeedsAuth(req)) return redirect(res, '/login')
  if (sendFile(res, join(OUTPUT_DIR, 'index.html'), { method: req.method })) return
  return sendText(res, 503, '还没有数据，先去 /settings 点一次刷新')
}

function handleArchive(req, res, pathname) {
  if (pageNeedsAuth(req)) return redirect(res, '/login')

  const match = ARCHIVE_RE.exec(pathname)
  if (!match) return sendText(res, 404, '归档不存在')

  const file = join(ARCHIVE_DIR, `${match[1]}.html`)
  if (!insideDir(ARCHIVE_DIR, `${match[1]}.html`)) return sendText(res, 400, '非法路径')
  if (sendFile(res, file, { method: req.method })) return
  return sendText(res, 404, '这一天没有速递')
}

function handleWebPage(req, res, file, needAuth) {
  if (needAuth && !isAuthenticated(req)) return redirect(res, '/login')
  const full = insideDir(WEB_DIR, file)
  if (!full) return sendText(res, 400, '非法路径')
  if (sendFile(res, full, { method: req.method })) return
  return sendText(res, 503, '前端页面还没就绪')
}

function handleAsset(req, res, rest) {
  let decoded
  try {
    decoded = decodeURIComponent(rest)
  } catch {
    return sendText(res, 400, '非法路径')
  }
  if (decoded.includes('\0')) return sendText(res, 400, '非法路径')

  // 先按 /assets/x 映射到 src/web/x，再兼容 src/web/assets/x
  for (const base of [WEB_DIR, join(WEB_DIR, 'assets')]) {
    const full = insideDir(base, decoded)
    if (!full) continue
    if (existsSync(full) && statSync(full).isFile()) {
      if (sendFile(res, full, { method: req.method, cache: 'public, max-age=300' })) return
    }
  }
  return sendText(res, 404, '资源不存在')
}

// ────────────────────────────── 登录 ──────────────────────────────

async function handleLoginPost(req, res) {
  const body = await parseBody(req, MAX_LOGIN_BODY).catch((err) => {
    sendJson(res, err.statusCode ?? 400, { ok: false, error: err.message })
    return null
  })
  if (!body) return

  const password = typeof body.password === 'string' ? body.password : ''
  const days = Number(currentConfig()?.server?.sessionDays) || 30

  if (verifyPassword(password)) {
    redirect(res, '/settings', {
      'Set-Cookie': sessionCookie(createSession(days), days * 86400),
    })
    return
  }

  // 口令错时慢一点，给暴力尝试加点成本
  await new Promise((done) => setTimeout(done, 300))
  redirect(res, '/login?e=1')
}

function handleLogoutPost(req, res) {
  redirect(res, '/', { 'Set-Cookie': clearSessionCookie() })
}

// ────────────────────────────── API ──────────────────────────────

function apiGuard(req, res) {
  if (isAuthenticated(req)) return true
  sendJson(res, 401, { ok: false, error: '需要登录' })
  return false
}

async function handleApi(req, res, pathname) {
  const method = req.method

  if (pathname === '/api/session') {
    if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed(res, 'GET')
    return sendJson(res, 200, { authenticated: isAuthenticated(req) })
  }

  if (pathname === '/api/health') {
    if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed(res, 'GET')
    return sendJson(res, 200, getHealth())
  }

  if (pathname === '/api/config') {
    if (method === 'GET' || method === 'HEAD') {
      if (!apiGuard(req, res)) return
      return sendJson(res, 200, { ok: true, config: getPublicConfig() })
    }
    if (method === 'PUT') {
      if (!apiGuard(req, res)) return
      let patch
      try {
        patch = await parseBody(req, MAX_CONFIG_BODY)
      } catch (err) {
        return sendJson(res, err.statusCode ?? 400, { ok: false, error: err.message })
      }
      const result = updateConfig(patch)
      if (!result.ok) return sendJson(res, 400, { ok: false, error: result.error })
      return sendJson(res, 200, { ok: true, config: result.config })
    }
    return methodNotAllowed(res, 'GET, PUT')
  }

  if (pathname === '/api/refresh') {
    if (method !== 'POST') return methodNotAllowed(res, 'POST')
    if (!apiGuard(req, res)) return
    try {
      const { digest } = await refresh()
      return sendJson(res, 200, { ok: true, date: digest.date, stats: digest.stats })
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: String(err?.message ?? err) })
    }
  }

  if (pathname === '/api/digest') {
    if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed(res, 'GET')
    if (requireLoginToView() && !isAuthenticated(req)) {
      return sendJson(res, 401, { ok: false, error: '需要登录' })
    }
    const latest = readLatest()
    if (!latest) {
      return sendJson(res, 404, { ok: false, error: '还没有生成过速递，先去 /settings 点一次刷新' })
    }
    return sendJson(res, 200, latest.digest)
  }

  return sendJson(res, 404, { ok: false, error: '接口不存在' })
}

function methodNotAllowed(res, allow) {
  res.setHeader('Allow', allow)
  sendJson(res, 405, { ok: false, error: `只支持 ${allow}` })
}

// ────────────────────────────── 分发 ──────────────────────────────

async function handler(req, res) {
  const startedAt = Date.now()
  const rawUrl = req.url ?? '/'
  const queryIndex = rawUrl.indexOf('?')
  const pathname = queryIndex >= 0 ? rawUrl.slice(0, queryIndex) : rawUrl
  const method = req.method ?? 'GET'

  res.on('finish', () => {
    const ms = Date.now() - startedAt
    console.log(`${method} ${rawUrl} → ${res.statusCode} ${ms}ms`)
  })

  const isRead = method === 'GET' || method === 'HEAD'

  try {
    // API 优先，避免 /api 被页面规则吃掉
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      return await handleApi(req, res, pathname)
    }

    if (isRead) {
      if (pathname === '/') return handleIndex(req, res)
      if (pathname === '/login') return handleWebPage(req, res, 'login.html', false)
      if (pathname === '/settings') return handleWebPage(req, res, 'settings.html', true)
      if (pathname.startsWith('/archive/')) return handleArchive(req, res, pathname)
      if (pathname.startsWith('/assets/')) return handleAsset(req, res, pathname.slice('/assets/'.length))
      if (pathname === '/favicon.ico') {
        res.writeHead(204, { 'Cache-Control': 'public, max-age=86400' })
        return res.end()
      }
      if (ROOT_ASSET_RE.test(pathname)) return handleAsset(req, res, pathname.slice(1))
    }

    if (method === 'POST' && pathname === '/login') return await handleLoginPost(req, res)
    if (method === 'POST' && pathname === '/logout') return handleLogoutPost(req, res)

    if (isRead) return sendText(res, 404, '页面不存在')
    return sendJson(res, 404, { ok: false, error: '路由不存在' })
  } catch (err) {
    console.error('❌ 未捕获错误：', err)
    if (!res.headersSent) {
      if (pathname.startsWith('/api/')) {
        sendJson(res, 500, { ok: false, error: '服务器内部错误' })
      } else {
        sendText(res, 500, '服务器内部错误')
      }
    } else {
      res.destroy()
    }
  }
}

/**
 * 创建 HTTP 服务（不监听），方便测试和 dev 脚本复用。
 * @returns {import('node:http').Server}
 */
export function createServer() {
  const server = http.createServer((req, res) => {
    handler(req, res)
  })
  server.keepAliveTimeout = 5_000
  server.headersTimeout = 10_000
  return server
}

/**
 * 读取配置并启动服务。
 * @param {{port?: number, host?: string, log?: boolean}} [opts]
 * @returns {Promise<{server: import('node:http').Server, port: number, host: string}>}
 */
export async function startServer(opts = {}) {
  const config = currentConfig()
  const port = Number(opts.port ?? config?.server?.port ?? 4310)
  const host = opts.host ?? config?.server?.host ?? '127.0.0.1'

  // 首次启动时把口令打印出来（在监听前做，日志顺序更好读）
  ensureAuth()

  const server = createServer()

  await new Promise((resolvePromise, reject) => {
    const onError = (err) => {
      server.removeListener('listening', onListening)
      if (err.code === 'EADDRINUSE') {
        reject(
          new Error(
            `端口 ${port} 已被占用。换个端口：改 config/brief.json 的 server.port，` +
              `或先执行 lsof -nP -iTCP:${port} -sTCP:LISTEN 看是谁占着`,
          ),
        )
        return
      }
      if (err.code === 'EACCES') {
        reject(new Error(`没有权限监听 ${host}:${port}（1024 以下端口需要 root）`))
        return
      }
      reject(err)
    }
    const onListening = () => {
      server.removeListener('error', onError)
      resolvePromise()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(port, host)
  })

  if (opts.log !== false) {
    const login = config?.server?.requireLoginToView ? '浏览需登录' : '浏览免登录'
    console.log('')
    console.log(`📰 每日速递 Web 已启动  http://${host}:${port}`)
    console.log(`   ${login} · /settings 需口令 · Ctrl+C 停止`)
    console.log('')
  }

  return { server, port, host }
}

// 直接 `node src/server/index.mjs` 时启动
const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : ''
if (import.meta.url === entry) {
  startServer()
    .then(({ server }) => {
      const shutdown = (signal) => {
        console.log(`\n收到 ${signal}，正在关闭…`)
        server.close(() => process.exit(0))
        setTimeout(() => process.exit(0), 3_000).unref()
      }
      process.on('SIGINT', () => shutdown('SIGINT'))
      process.on('SIGTERM', () => shutdown('SIGTERM'))
    })
    .catch((err) => {
      console.error(`❌ 启动失败：${err.message}`)
      process.exit(1)
    })
}
