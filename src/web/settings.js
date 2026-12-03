/**
 * 设置页逻辑：全部数据来自 GET /api/config，页面里不硬编码任何分类或榜单。
 *
 * 约定（见 SCHEMA.md 第二部分）：
 *   GET  /api/session  -> { authenticated }
 *   GET  /api/config   -> 完整配置（分类 / 榜单 / 屏蔽组 / caps）
 *   PUT  /api/config   -> body 只带改动的 categories / boards / block.groups -> { ok, config }
 *   POST /api/refresh  -> 采集 + 生成，可能耗时十几秒 -> { ok, date, stats }
 */

const REFRESH_TIMEOUT = 60_000
const SAVE_TIMEOUT = 15_000
const QUOTA_MAX = 50
const LIMIT_MAX = 50

const state = {
  cfg: null,      // 服务端配置原始快照
  base: null,     // 「已保存」状态，用来算 diff 与 dirty
  saving: false,
  refreshing: false,
}

const $ = (id) => document.getElementById(id)

/* ── 工具 ─────────────────────────────────────────────── */

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function clampInt(raw, max) {
  const n = Number(raw)
  if (!Number.isFinite(n)) return 0
  return Math.min(max, Math.max(0, Math.round(n)))
}

function stamp(d = new Date()) {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function setStatus(text, kind = '') {
  const el = $('status')
  el.textContent = text
  el.className = `status${kind ? ` is-${kind}` : ''}`
}

/* ── 读取表单（DOM 是唯一真相） ────────────────────────── */

function collectCategories() {
  return [...$('cat-list').querySelectorAll('[data-cat]')].map((row) => ({
    key: row.dataset.cat,
    enabled: row.querySelector('[data-field="enabled"]').checked,
    quota: clampInt(row.querySelector('[data-field="quota"]').value, QUOTA_MAX),
  }))
}

function collectBoards() {
  return [...$('board-list').querySelectorAll('[data-board]')].map((row) => ({
    key: row.dataset.board,
    enabled: row.querySelector('[data-field="enabled"]').checked,
    limit: clampInt(row.querySelector('[data-field="limit"]').value, LIMIT_MAX),
  }))
}

function collectGroups() {
  return [...$('block-list').querySelectorAll('[data-group]')].map((row) => ({
    id: row.dataset.group,
    enabled: row.querySelector('[data-field="enabled"]').checked,
  }))
}

/* ── 差异：只提交真的改过的条目 ───────────────────────── */

function diff(before, after, fields) {
  const byKey = new Map(before.map((it) => [it.key ?? it.id, it]))
  const out = []
  for (const item of after) {
    const prev = byKey.get(item.key ?? item.id)
    if (!prev) continue
    const changed = fields.some((f) => prev[f] !== item[f])
    if (changed) out.push(item)
  }
  return out
}

function buildPayload() {
  const cats = diff(state.base.categories, collectCategories(), ['enabled', 'quota'])
  const boards = diff(state.base.boards, collectBoards(), ['enabled', 'limit'])
  const groups = diff(state.base.groups, collectGroups(), ['enabled'])

  const payload = {}
  if (cats.length) payload.categories = cats
  if (boards.length) payload.boards = boards
  if (groups.length) payload.block = { groups }
  return payload
}

function isDirty() {
  return Object.keys(buildPayload()).length > 0
}

function syncUI() {
  const dirty = isDirty()
  $('btn-save').disabled = !dirty || state.saving
  if (dirty) document.body.dataset.dirty = '1'
  else delete document.body.dataset.dirty
}

/* ── 渲染：分类 ───────────────────────────────────────── */

function catRow(c) {
  const off = !c.enabled
  return `<div class="row${off ? ' is-off' : ''}" data-cat="${esc(c.key)}">
      <div class="row-main">
        <span class="row-name">${esc(c.label)}<i class="row-key">${esc(c.key)}</i></span>
      </div>
      <div class="row-ctl">
        <span class="ctl-num">
          <label class="ctl-label" for="q-${esc(c.key)}">条数</label>
          <input class="num" id="q-${esc(c.key)}" type="number" inputmode="numeric"
                 min="0" max="${QUOTA_MAX}" step="1" value="${clampInt(c.quota, QUOTA_MAX)}"
                 data-field="quota" aria-label="${esc(c.label)} 配额">
        </span>
        <label class="tgl" title="启用 ${esc(c.label)}">
          <input type="checkbox" data-field="enabled" aria-label="启用 ${esc(c.label)}"${c.enabled ? ' checked' : ''}>
          <span class="tgl-track"></span>
        </label>
      </div>
    </div>`
}

function renderCategories() {
  const cats = state.cfg.categories ?? []
  $('cat-list').innerHTML = cats.map(catRow).join('')
  $('cat-count').textContent = `${cats.filter((c) => c.enabled).length}/${cats.length} 启用`
}

function renderSum() {
  const cats = collectCategories()
  const cap = Number(state.cfg.caps?.total ?? 30)
  const on = cats.filter((c) => c.enabled)
  const sum = on.reduce((n, c) => n + c.quota, 0)

  $('sum-now').textContent = sum
  $('sum-cap').textContent = cap
  $('sum-fill').style.width = `${Math.min(100, cap ? (sum / cap) * 100 : 0)}%`
  $('cat-sum').classList.toggle('is-over', sum > cap)

  const msg = $('sum-msg')
  if (!on.length) msg.textContent = '所有分类都关着'
  else if (sum > cap) msg.textContent = `超出 ${sum - cap} 条，后端会按比例压缩`
  else if (sum < cap) msg.textContent = `还空 ${cap - sum} 条`
  else msg.textContent = '刚好铺满'
}

/* ── 渲染：数据源 ─────────────────────────────────────── */

function boardRow(b) {
  // 服务端对「技术上采不到」的榜单打 unavailable:true 并给 reason（用户自己关的不打）
  const unavailable = b.unavailable === true || (Boolean(b.reason || b.$reason) && !b.enabled)
  const disabled = unavailable ? ' disabled' : ''
  const note = unavailable ? esc(b.reason || b.$reason) : b.note || b.$note ? esc(b.note || b.$note) : ''
  return `<div class="row${unavailable ? ' is-off' : ''}" data-board="${esc(b.key)}">
      <div class="row-main">
        <span class="row-name">${esc(b.name ?? b.key)}</span>
        ${note ? `<span class="row-note">${note}</span>` : ''}
      </div>
      <div class="row-ctl">
        <span class="ctl-num">
          <label class="ctl-label" for="l-${esc(b.key)}">每榜</label>
          <input class="num" id="l-${esc(b.key)}" type="number" inputmode="numeric"
                 min="0" max="${LIMIT_MAX}" step="1" value="${clampInt(b.limit, LIMIT_MAX)}"
                 data-field="limit" aria-label="${esc(b.name ?? b.key)} 每榜条数"${disabled}>
        </span>
        <label class="tgl" title="${unavailable ? '暂不可用' : `启用 ${esc(b.name ?? b.key)}`}">
          <input type="checkbox" data-field="enabled" aria-label="启用 ${esc(b.name ?? b.key)}"${b.enabled ? ' checked' : ''}${disabled}>
          <span class="tgl-track"></span>
        </label>
      </div>
    </div>`
}

function renderBoards() {
  const cats = state.cfg.categories ?? []
  const boards = state.cfg.boards ?? []
  const known = new Set(cats.map((c) => c.key))

  const groups = cats.map((c) => ({
    key: c.key,
    label: c.label,
    enabled: c.enabled,
    boards: boards.filter((b) => b.category === c.key),
  }))
  const orphans = boards.filter((b) => !known.has(b.category))
  if (orphans.length) {
    groups.push({ key: '_other', label: '未归类', enabled: true, boards: orphans })
  }

  const html = groups
    .filter((g) => g.boards.length)
    .map((g) => {
      const onCount = g.boards.filter((b) => b.enabled).length
      return `<div class="grp${g.enabled ? '' : ' is-muted'}">
        <span class="grp-name">${esc(g.label)}</span>
        ${g.enabled ? '' : '<span class="grp-hint">分类已关闭</span>'}
        <span class="grp-meta">${onCount}/${g.boards.length} 开</span>
      </div>${g.boards.map(boardRow).join('')}`
    })
    .join('')

  $('board-list').innerHTML = html
  $('board-count').textContent = `${boards.filter((b) => b.enabled).length}/${boards.length} 开`
}

function refreshGroupCounts() {
  // 开关变化后同步分组标题上的「x/y 开」与顶部计数
  const boards = collectBoards()
  const onTotal = boards.filter((b) => b.enabled).length
  $('board-count').textContent = `${onTotal}/${boards.length} 开`

  for (const grp of $('board-list').querySelectorAll('.grp')) {
    const next = grp.nextElementSibling
    let total = 0
    let on = 0
    let node = next
    while (node && node.classList.contains('row')) {
      total += 1
      if (node.querySelector('[data-field="enabled"]').checked) on += 1
      node = node.nextElementSibling
    }
    const meta = grp.querySelector('.grp-meta')
    if (meta) meta.textContent = `${on}/${total} 开`
  }

  const cats = collectCategories()
  $('cat-count').textContent = `${cats.filter((c) => c.enabled).length}/${cats.length} 启用`
  for (const row of $('cat-list').querySelectorAll('[data-cat]')) {
    row.classList.toggle('is-off', !row.querySelector('[data-field="enabled"]').checked)
  }
}

/* ── 渲染：屏蔽组 ─────────────────────────────────────── */

function renderBlocks() {
  const groups = state.cfg.block?.groups ?? []
  $('block-list').innerHTML = groups
    .map(
      (g) => `<div class="row" data-group="${esc(g.id)}">
      <div class="row-main">
        <span class="row-name">${esc(g.label)}</span>
        <span class="row-note">${(g.patterns ?? []).length} 条正则 · 命中即丢弃</span>
      </div>
      <div class="row-ctl">
        <label class="tgl" title="启用 ${esc(g.label)}">
          <input type="checkbox" data-field="enabled" aria-label="启用屏蔽组 ${esc(g.label)}"${g.enabled ? ' checked' : ''}>
          <span class="tgl-track"></span>
        </label>
      </div>
    </div>`,
    )
    .join('')

  const on = groups.filter((g) => g.enabled).length
  const rules = groups.reduce((n, g) => n + (g.patterns ?? []).length, 0)
  $('block-count').textContent = `${on}/${groups.length} 组 · ${rules} 条`
}

/* ── 事件 ─────────────────────────────────────────────── */

function bind() {
  $('cat-list').addEventListener('input', (e) => {
    if (e.target.dataset.field !== 'quota') return
    renderSum()
    syncUI()
  })

  $('cat-list').addEventListener('change', (e) => {
    const el = e.target
    if (el.dataset.field === 'quota') {
      el.value = clampInt(el.value, QUOTA_MAX)
      renderSum()
    } else if (el.dataset.field === 'enabled') {
      renderSum()
      refreshGroupCounts()
    }
    syncUI()
  })

  // 数字框失焦时把越界值收敛回合法区间
  $('cat-list').addEventListener('focusout', (e) => {
    if (e.target.dataset?.field !== 'quota') return
    e.target.value = clampInt(e.target.value, QUOTA_MAX)
    renderSum()
    syncUI()
  })

  $('board-list').addEventListener('input', (e) => {
    if (e.target.dataset.field !== 'limit') return
    syncUI()
  })

  $('board-list').addEventListener('change', (e) => {
    const el = e.target
    if (el.dataset.field === 'limit') el.value = clampInt(el.value, LIMIT_MAX)
    else if (el.dataset.field === 'enabled') refreshGroupCounts()
    syncUI()
  })

  $('board-list').addEventListener('focusout', (e) => {
    if (e.target.dataset?.field !== 'limit') return
    e.target.value = clampInt(e.target.value, LIMIT_MAX)
    syncUI()
  })

  $('block-list').addEventListener('change', syncUI)

  $('btn-save').addEventListener('click', save)
  $('btn-refresh').addEventListener('click', refresh)

  window.addEventListener('beforeunload', (e) => {
    if (!isDirty() || state.saving) return
    e.preventDefault()
    e.returnValue = ''
  })
}

/* ── 保存 ─────────────────────────────────────────────── */

async function save() {
  if (state.saving) return
  const payload = buildPayload()
  if (!Object.keys(payload).length) return

  // 提交瞬间快照表单：请求在途时用户改的值不能被当成「已保存」
  const submitted = {
    categories: collectCategories(),
    boards: collectBoards(),
    groups: collectGroups(),
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), SAVE_TIMEOUT)

  state.saving = true
  const btn = $('btn-save')
  btn.disabled = true
  btn.textContent = '保存中…'
  setStatus('')

  try {
    const res = await fetch('/api/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })
    const data = await res.json().catch(() => ({}))

    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `保存失败（${res.status}）`)
    }

    // 以提交时的快照作为新基线
    state.base = {
      ...state.base,
      categories: mergeBy(state.base.categories, submitted.categories),
      boards: mergeBy(state.base.boards, submitted.boards),
      groups: mergeBy(state.base.groups, submitted.groups),
    }
    if (data.config) state.cfg = data.config
    setStatus(`已保存 · ${stamp()}`, 'ok')
  } catch (err) {
    setStatus(
      err.name === 'AbortError' ? `保存超时（${SAVE_TIMEOUT / 1000} 秒）` : err.message || '保存失败',
      'err',
    )
  } finally {
    clearTimeout(timer)
    state.saving = false
    btn.textContent = '保存'
    syncUI()
  }
}

function mergeBy(before, after) {
  const map = new Map(after.map((it) => [it.key ?? it.id, it]))
  return before.map((it) => ({ ...it, ...(map.get(it.key ?? it.id) ?? {}) }))
}

/* ── 重新生成 ─────────────────────────────────────────── */

async function refresh() {
  if (state.refreshing) return
  state.refreshing = true
  const btn = $('btn-refresh')
  const label = btn.textContent
  btn.disabled = true
  btn.classList.add('is-busy')
  btn.innerHTML = '<span class="spinner" aria-hidden="true"></span>采集中…'
  setStatus('正在抓取各榜单，可能要十几秒…')

  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), REFRESH_TIMEOUT)
  const started = Date.now()

  try {
    const res = await fetch('/api/refresh', { method: 'POST', signal: ctrl.signal })
    const data = await res.json().catch(() => ({}))

    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `生成失败（${res.status}）`)
    }

    const secs = ((Date.now() - started) / 1000).toFixed(1)
    const kept = data.stats?.kept ?? data.kept ?? 0
    setStatus(`留下 ${kept} 条 · 用时 ${secs} 秒`, 'ok')
  } catch (err) {
    if (err.name === 'AbortError') {
      setStatus('超时了（60 秒）。采集可能还在跑，稍后刷新看看。', 'err')
    } else {
      setStatus(err.message || '生成失败', 'err')
    }
  } finally {
    clearTimeout(timer)
    state.refreshing = false
    btn.classList.remove('is-busy')
    btn.textContent = label
    btn.disabled = false
  }
}

/* ── 启动 ─────────────────────────────────────────────── */

function showGate(reason) {
  $('app').hidden = true
  $('gate').hidden = false
  $('session-flag').hidden = true
  $('logout-form').hidden = true
  document.querySelector('.page-lede').textContent = '设置页需要口令，登录后即可调整每天速递的份量与来源。'
  if (reason) {
    $('gate').querySelector('h2').textContent = reason
    $('gate').querySelector('p').textContent = '服务端没有响应，稍后重试或检查进程是否在跑。'
  }
}

function normalizeConfig(raw) {
  const cfg = raw && typeof raw === 'object' ? raw : {}
  const cats = Array.isArray(cfg.categories) ? cfg.categories : []
  const boards = Array.isArray(cfg.boards) ? cfg.boards : []
  const groups = Array.isArray(cfg.block?.groups) ? cfg.block.groups : []

  return {
    raw: cfg,
    categories: cats.map((c) => ({
      key: String(c.key ?? ''),
      label: String(c.label ?? c.key ?? ''),
      quota: clampInt(c.quota, QUOTA_MAX),
      enabled: c.enabled !== false,
    })),
    boards: boards.map((b) => ({
      key: String(b.key ?? ''),
      name: String(b.name ?? b.key ?? ''),
      category: String(b.category ?? ''),
      limit: clampInt(b.limit, LIMIT_MAX),
      enabled: b.enabled !== false,
      reason: b.reason ?? b.$reason ?? '',
      unavailable: b.unavailable === true,
      $note: b.$note ?? b.note ?? '',
    })),
    groups: groups.map((g) => ({
      id: String(g.id ?? ''),
      label: String(g.label ?? g.id ?? ''),
      enabled: g.enabled !== false,
      patterns: Array.isArray(g.patterns) ? g.patterns : [],
    })),
  }
}

async function boot() {
  let session
  try {
    const res = await fetch('/api/session', { headers: { accept: 'application/json' } })
    session = await res.json()
  } catch {
    showGate('连不上服务')
    return
  }

  if (!session?.authenticated) {
    showGate()
    return
  }

  $('session-flag').hidden = false

  let raw
  try {
    const res = await fetch('/api/config', { headers: { accept: 'application/json' } })
    if (!res.ok) throw new Error(`读取配置失败（${res.status}）`)
    const body = await res.json()
    // 服务端统一返回 { ok, config } 信封；这里兼容裸配置，两种都能吃
    raw = body?.config ?? body
  } catch (err) {
    showGate('读不到配置')
    return
  }

  const cfg = normalizeConfig(raw)
  state.cfg = { ...cfg, ...(raw ?? {}), caps: raw?.caps ?? {} }
  state.cfg.categories = cfg.categories
  state.cfg.boards = cfg.boards
  state.cfg.block = { groups: cfg.groups }
  state.base = {
    categories: structuredClone(cfg.categories),
    boards: structuredClone(cfg.boards),
    groups: structuredClone(cfg.groups),
  }

  renderCategories()
  renderSum()
  renderBoards()
  renderBlocks()
  bind()
  $('app').hidden = false
  syncUI()
}

boot()
