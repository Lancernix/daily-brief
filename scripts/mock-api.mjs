#!/usr/bin/env node
/**
 * 本地 mock：给前端单独调试用，不依赖 src/server。
 *
 *   node scripts/mock-api.mjs            # 4311 端口，已登录
 *   MOCK_LOGGED_OUT=1 node scripts/mock-api.mjs
 *   MOCK_REFRESH_FAIL=1 node scripts/mock-api.mjs
 *
 * 托管 src/web/ 的静态文件，并用 config/brief.json 的真实数据 mock：
 *   GET  /api/session   PUT /api/config
 *   GET  /api/config    POST /api/refresh
 *   POST /login         POST /logout
 */

import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join, extname, normalize } from 'node:path'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const WEB = join(ROOT, 'src', 'web')
const CONFIG = join(ROOT, 'config', 'brief.json')
const OUT = join(ROOT, 'output')

const PORT = Number(process.env.PORT || 4311)
const LOGGED_OUT = process.env.MOCK_LOGGED_OUT === '1'
const REFRESH_FAIL = process.env.MOCK_REFRESH_FAIL === '1'
const REFRESH_STALL = process.env.MOCK_REFRESH_STALL === '1'
const PASSWORD = process.env.MOCK_PASSWORD || 'demo'

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
}

/* ── 配置读写（内存里改，不碰 config/brief.json） ─────── */

async function loadConfig() {
  return JSON.parse(await readFile(CONFIG, 'utf8'))
}

/** 模拟服务端行为：去掉 $comment，保留 $reason（前端要靠它解释为什么灰掉） */
function sanitize(cfg) {
  const clone = JSON.parse(JSON.stringify(cfg))
  delete clone.$comment
  if (clone.block) delete clone.block.$comment
  for (const b of clone.boards ?? []) {
    delete b.$note
    // 跟服务端一致：技术上采不到的榜转成 reason + unavailable，其余 $ 字段全剥
    if (b.$reason && b.enabled === false) {
      b.reason = b.$reason
      b.unavailable = true
    }
    delete b.$reason
  }
  return clone
}

/* ── HTTP 小工具 ──────────────────────────────────────── */

function json(res, status, body) {
  const buf = Buffer.from(JSON.stringify(body))
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': buf.length,
    'cache-control': 'no-store',
  })
  res.end(buf)
}

function redirect(res, to) {
  res.writeHead(302, { location: to, 'cache-control': 'no-store' })
  res.end()
}

async function readBody(req, limit = 1 << 20) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw new Error('body too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function serveStatic(res, pathname, search = '') {
  // 只允许白名单文件名，天然挡掉路径穿越
  const name = normalize(pathname.replace(/^\/+/, '').replace(/^assets\//, ''))
  const allowed = new Set(['login.html', 'settings.html', 'app.css', 'tokens.css', 'settings.js'])
  let file
  let fallback = false

  if (allowed.has(name)) {
    file = join(WEB, name)
  } else if (name === '' || name === '.' || name === 'index.html') {
    file = join(OUT, 'index.html')
    fallback = true
  } else {
    return false
  }

  try {
    let buf = await readFile(file)

    // 仅供截图：?shift=N 把整页上移 N 像素，方便看长页面下半部分
    const params = new URLSearchParams(search)
    const shift = Number(params.get('shift') || 0)
    if (shift > 0 && name.endsWith('.html')) {
      buf = Buffer.from(
        buf
          .toString('utf8')
          .replace('</head>', `<style>body{position:relative;top:-${shift}px}</style></head>`),
      )
    }

    // 仅供调试：?probe=1 找出超出视口的元素
    if (params.get('probe') === '1' && name.endsWith('.html')) {
      const probe = `<script>setTimeout(function(){
        var w = document.documentElement.clientWidth;
        var bad = [].slice.call(document.querySelectorAll('body *')).filter(function(el){
          var r = el.getBoundingClientRect(); return r.right > w + 0.5 || r.left < -0.5;
        }).slice(0, 14).map(function(el){
          var r = el.getBoundingClientRect();
          return el.tagName.toLowerCase() + '.' + (el.className || '-') + ' left=' + Math.round(r.left) + ' right=' + Math.round(r.right) + ' w=' + Math.round(r.width);
        });
        var d = document.createElement('pre');
        d.style.cssText = 'position:fixed;left:0;top:0;z-index:9999;background:#fff;color:#000;font:11px/1.4 monospace;white-space:pre-wrap;padding:6px;border:1px solid #000';
        d.textContent = 'client=' + w + ' scrollW=' + document.documentElement.scrollWidth + '\\n' + bad.join('\\n');
        document.body.appendChild(d);
      }, 400)</script>`
      buf = Buffer.from(buf.toString('utf8').replace('</body>', probe + '</body>'))
    }

    res.writeHead(200, {
      'content-type': MIME[extname(file)] || 'application/octet-stream',
      'cache-control': 'no-store',
    })
    res.end(buf)
    return true
  } catch {
    if (fallback) return false
    return false
  }
}

/* ── 服务器 ───────────────────────────────────────────── */

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`)
  const path = url.pathname
  const method = req.method || 'GET'
  console.log(`${method} ${path}${url.search}`)

  try {
    if (path === '/api/session') {
      return json(res, 200, { authenticated: !LOGGED_OUT })
    }

    if (path === '/api/config' && method === 'GET') {
      const cfg = await loadConfig()
      return json(res, 200, sanitize(cfg))
    }

    if (path === '/api/config' && method === 'PUT') {
      if (LOGGED_OUT) return json(res, 401, { ok: false, error: '未登录' })
      const patch = JSON.parse((await readBody(req)) || '{}')
      const cfg = await loadConfig()

      if (Array.isArray(patch.categories)) {
        for (const p of patch.categories) {
          const target = (cfg.categories ?? []).find((c) => c.key === p.key)
          if (!target) return json(res, 400, { ok: false, error: `未知分类 ${p.key}` })
          if (p.quota != null && (p.quota < 0 || p.quota > 50)) {
            return json(res, 400, { ok: false, error: `quota 超出 0-50：${p.key}` })
          }
          if (p.quota != null) target.quota = p.quota
          if (p.enabled != null) target.enabled = p.enabled
        }
      }
      if (Array.isArray(patch.boards)) {
        for (const p of patch.boards) {
          const target = (cfg.boards ?? []).find((b) => b.key === p.key)
          if (!target) return json(res, 400, { ok: false, error: `未知榜单 ${p.key}` })
          if (p.limit != null) target.limit = p.limit
          if (p.enabled != null) target.enabled = p.enabled
        }
      }
      if (Array.isArray(patch.block?.groups)) {
        for (const p of patch.block.groups) {
          const target = (cfg.block?.groups ?? []).find((g) => g.id === p.id)
          if (!target) return json(res, 400, { ok: false, error: `未知屏蔽组 ${p.id}` })
          if (p.enabled != null) target.enabled = p.enabled
        }
      }

      console.log('   patch =', JSON.stringify(patch))
      return json(res, 200, { ok: true, config: sanitize(cfg) })
    }

    if (path === '/api/refresh' && method === 'POST') {
      if (LOGGED_OUT) return json(res, 401, { ok: false, error: '未登录' })
      if (REFRESH_STALL) return // 故意不响应，用来验证前端 60s 超时
      await new Promise((r) => setTimeout(r, 3000)) // 模拟真实采集耗时
      if (REFRESH_FAIL) {
        return json(res, 500, { ok: false, error: '采集失败：upstream 502' })
      }
      return json(res, 200, {
        ok: true,
        date: new Date().toISOString().slice(0, 10),
        stats: { fetched: 412, blocked: 96, deduped: 58, kept: 30, boards: 21, failedBoards: [] },
      })
    }

    if (path === '/login' && method === 'POST') {
      const body = new URLSearchParams(await readBody(req))
      if (body.get('password') === PASSWORD) return redirect(res, '/settings.html')
      return redirect(res, '/login.html?e=1')
    }

    if (path === '/logout' && method === 'POST') {
      return redirect(res, '/login.html')
    }

    if (path === '/' || path === '') {
      return redirect(res, '/settings.html')
    }

    if (method === 'GET' && (await serveStatic(res, path, url.search))) return

    json(res, 404, { ok: false, error: 'not found' })
  } catch (err) {
    console.error('  !!', err)
    json(res, 500, { ok: false, error: String(err?.message || err) })
  }
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`mock → http://127.0.0.1:${PORT}/settings.html`)
  console.log(`  session: ${LOGGED_OUT ? '未登录' : '已登录'} · refresh: ${REFRESH_FAIL ? '失败' : '成功（3s）'}`)
})
