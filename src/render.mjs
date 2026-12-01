/**
 * 渲染层：Digest -> 单文件 HTML
 *
 * 入口：render(digest, config) -> string
 * 输出零外部依赖：CSS 内联、系统字体栈、无图片、无 CDN。
 */

import { readFileSync } from 'node:fs'

const TEMPLATE = readFileSync(new URL('../templates/brief.html', import.meta.url), 'utf8')
/** 令牌层在构建时内联，保证产物是单文件、零外部请求 */
const TOKENS = readFileSync(new URL('./web/tokens.css', import.meta.url), 'utf8')

const SECTION_NO = ['01', '02', '03', '04', '05', '06']

/* ── 小工具 ───────────────────────────────────────────── */

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** 12.4 -> '12'；1204 -> '1,204' */
function num(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return '0'
  return n.toLocaleString('en-US')
}

/** 榜单排名：'第 1 位' */
function rankText(rank) {
  return Number.isFinite(Number(rank)) ? `第 ${Number(rank)} 位` : ''
}

/** 从 ISO 串里取 HH:MM，避免跨时区解析 */
function clockOf(iso) {
  const m = String(iso ?? '').match(/T(\d{2}):(\d{2})/)
  return m ? `${m[1]}:${m[2]}` : ''
}

/* ── 片段 ─────────────────────────────────────────────── */

function renderStats(stats) {
  const cells = [
    { value: stats.boards, label: '个榜单' },
    { value: stats.fetched, label: '条抓取' },
    // 过期（超过 caps.maxAgeHours 的旧闻）为 0 时不占位置：这条链路上的 0 没有信息量
    ...(Number(stats.stale) > 0 ? [{ value: stats.stale, label: '条过期' }] : []),
    { value: stats.blocked, label: '条屏蔽' },
    { value: stats.deduped, label: '条合并' },
    { value: stats.kept, label: '条留下', key: true },
  ]
  const html = cells
    .filter((c) => Number.isFinite(Number(c.value)))
    .map(
      (c) =>
        `<div class="stat${c.key ? ' is-key' : ''}"><b>${num(c.value)}</b><i>${esc(c.label)}</i></div>`,
    )
    .join('\n    ')
  return `<div class="stats">\n    ${html}\n  </div>`
}

function renderMeta(item) {
  const parts = []
  if (item.boardName) parts.push(`<span class="src">${esc(item.boardName)}</span>`)
  // 英文源只有 GitHub 趋势一家，标出来免得跟中文条目混读
  if (item.lang === 'en') parts.push('<span class="lang">EN</span>')
  if (rankText(item.rank)) parts.push(`<span>${esc(rankText(item.rank))}</span>`)
  if (item.hotText) parts.push(`<span>${esc(item.hotText)}</span>`)

  const meta = parts.join('<span class="sep">·</span>')

  const also = Array.isArray(item.alsoOn) ? item.alsoOn.filter(Boolean) : []
  if (!also.length) return `<div class="meta">${meta}</div>`

  // 悬停提示里列出全部同题来源，标签本身只显示「另有 N 家」
  const tip = also.map((a) => `${a.boardName ?? a.board} ${rankText(a.rank)}`.trim()).join(' · ')
  const label = also.length === 1 ? '另有 1 家' : `另有 ${also.length} 家`
  const lead = meta ? `${meta}<span class="sep">·</span>` : ''
  return `<div class="meta">${lead}<span class="also" tabindex="0" title="${esc(
    tip,
  )}">${esc(label)}</span></div>`
}

function renderItem(item, index, state) {
  const no = String(index + 1).padStart(2, '0')
  const desc = String(item.desc ?? '').trim()
  const cardIndex = state.cards.length
  state.cards.push({
    title: item.title,
    desc,
    url: item.url,
    boardName: item.boardName ?? '',
    lang: item.lang === 'en' ? 'en' : 'zh',
    rank: item.rank ?? null,
    hotText: item.hotText ?? null,
    alsoOn: Array.isArray(item.alsoOn) ? item.alsoOn : [],
  })
  return `      <li class="item">
        <span class="no" aria-hidden="true">${no}</span>
        <div class="item-body">
          <h3 class="t"><button class="tlink" type="button" data-card="${cardIndex}" aria-haspopup="dialog">${esc(
            item.title,
          )}</button><a class="go" href="${esc(
            item.url,
          )}" target="_blank" rel="noopener noreferrer" title="去原站看全文" aria-label="去原站看全文">↗</a></h3>${desc ? `\n          <p class="d">${esc(desc)}</p>` : ''}
          ${renderMeta(item)}
        </div>
      </li>`
}

function renderSection(section, index, state) {
  const items = Array.isArray(section.items) ? section.items : []
  if (!items.length) return ''
  const no = SECTION_NO[index] ?? String(index + 1).padStart(2, '0')
  return `  <section class="sec" id="sec-${esc(section.category)}" aria-labelledby="sec-${esc(
    section.category,
  )}-h">
    <div class="sec-head">
      <span class="sec-no">${no}</span>
      <h2 id="sec-${esc(section.category)}-h">${esc(section.label)}</h2>
      <span class="sec-count">${items.length} 条</span>
    </div>
    <ol class="list">
${items.map((item, i) => renderItem(item, i, state)).join('\n')}
    </ol>
  </section>`
}

/** 分类导航：手机上横向滚动，点击跳到对应分区 */
function renderNav(sections) {
  if (!sections.length) return ''
  const links = sections
    .map((section, index) => {
      const no = SECTION_NO[index] ?? String(index + 1).padStart(2, '0')
      return `<a href="#sec-${esc(section.category)}"><span class="n">${no}</span>${esc(
        section.label,
      )}<span class="num">${section.items.length}</span></a>`
    })
    .join('\n    ')
  return `<nav class="nav" aria-label="分类导航">\n    ${links}\n  </nav>`
}

function renderFooter(digest, config) {
  const stats = digest.stats ?? {}
  const showBlocked = config?.render?.showBlockedStat !== false
  const samples = Array.isArray(stats.blockedSamples) ? stats.blockedSamples : []
  const generated = clockOf(digest.generatedAt)

  const stalePart =
    Number(stats.stale) > 0
      ? `<span class="arrow">→</span>超过 ${num(stats.maxAgeHours ?? 48)} 小时 <b>${num(stats.stale)}</b>`
      : ''
  const pipeline = `<div class="pipeline">抓取 <b>${num(stats.fetched)}</b>${stalePart}<span class="arrow">→</span>屏蔽 <b>${num(
    stats.blocked,
  )}</b><span class="arrow">→</span>去重 <b>${num(stats.deduped)}</b><span class="arrow">→</span><span class="keep">留下 <b>${num(
    stats.kept,
  )}</b></span></div>`

  const list = samples.length
    ? `<ul class="blist">
${samples
  .map(
    (s) => `        <li>
          <span class="grp">${esc(s.group || '其他')}</span>
          <span class="bt">${esc(s.title)}</span>
          <span class="bb">${esc(s.boardName || '')}</span>
        </li>`,
  )
  .join('\n')}
      </ul>`
    : `<p class="pipeline" style="border-bottom:0">今天没有可展示的样本。</p>`

  const failed = Array.isArray(stats.failedBoards) ? stats.failedBoards : []
  const failLine = failed.length
    ? `<span class="fail">${failed.length} 个榜单没抓到：${esc(failed.join('、'))}</span>`
    : `<span>榜单全部正常</span>`

  const details = showBlocked
    ? `  <details>
    <summary>今天被过滤掉了什么<span class="tag-count">${num(
      stats.blocked,
    )} 条</span><span class="caret" aria-hidden="true"></span></summary>
    <div class="blocked">
      ${pipeline}
      ${list}
    </div>
  </details>`
    : ''

  return `<footer class="foot">
${details}
  <div class="colophon">
    <span>${generated ? `${esc(generated)} 生成` : '生成完毕'}</span>
    <span>${num(stats.boards)} 个榜单 · ${failLine}</span>
    <a href="/settings">配置</a>
  </div>
</footer>`
}

/* ── 站内速读抽屉 ─────────────────────────────────────── */
function renderReader(cards) {
  const payload = JSON.stringify(cards).replace(/</g, '\\u003c')

  return `<script type="application/json" id="brief-cards">${payload}</script>
<dialog class="reader" id="reader" aria-label="速读">
  <div class="reader-inner">
    <div class="reader-top">
      <span class="reader-kicker">速读 · <span id="r-src"></span></span>
      <button class="reader-close" type="button" data-close aria-label="关闭">×</button>
    </div>
    <h2 class="reader-title" id="r-title"></h2>
    <p class="reader-desc" id="r-desc"></p>
    <p class="reader-meta" id="r-meta"></p>
    <div class="reader-also" id="r-also"></div>
    <div class="reader-actions">
      <a class="reader-go" id="r-go" href="#" target="_blank" rel="noopener noreferrer">去原站看全文 ↗</a>
      <span class="reader-hint">这里只放采集到的摘要，不转载原文</span>
    </div>
  </div>
</dialog>
<script>
(function () {
  var cards = JSON.parse(document.getElementById('brief-cards').textContent || '[]')
  var dlg = document.getElementById('reader')
  function put(id, text) { document.getElementById(id).textContent = text || '' }
  document.addEventListener('click', function (e) {
    var trigger = e.target.closest('[data-card]')
    if (trigger) {
      var c = cards[Number(trigger.getAttribute('data-card'))]
      if (!c) return
      put('r-src', c.boardName || '热榜')
      put('r-title', c.title)
      put('r-desc', c.desc || '这条榜单没有附带摘要，点「去原站看全文」查看原文。')
      var meta = [c.rank ? '第 ' + c.rank + ' 位' : '', c.hotText || ''].filter(Boolean).join(' · ')
      put('r-meta', meta)
      var also = document.getElementById('r-also')
      also.textContent = ''
      ;(c.alsoOn || []).forEach(function (a) {
        var tag = document.createElement('span')
        tag.className = 'reader-tag'
        tag.textContent = (a.boardName || a.board || '') + (a.rank ? ' 第 ' + a.rank + ' 位' : '')
        also.appendChild(tag)
      })
      document.getElementById('r-go').href = c.url
      dlg.showModal()
      return
    }
    if (e.target.closest('[data-close]') || e.target === dlg) dlg.close()
  })
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && dlg.open) dlg.close()
  })
})()
</script>`
}

/* ── 主入口 ───────────────────────────────────────────── */

export function render(digest, config = {}) {
  const cfg = config ?? {}
  const title = cfg.render?.title || '每日速递'
  const subtitle = cfg.render?.subtitle || ''
  const stats = digest.stats ?? {}
  const sections = (Array.isArray(digest.sections) ? digest.sections : []).filter(
    (s) => s && Array.isArray(s.items) && s.items.length,
  )

  const updated = clockOf(digest.generatedAt)
  const kicker = `<div class="kicker">
    <span class="left">
      <span class="date">${esc(digest.date ?? '')}</span>
      <span class="wk">${esc(digest.weekday ?? '')}</span>
    </span>${updated ? `\n    <span class="upt">${esc(updated)} 更新</span>` : ''}
  </div>`

  const header = `<header class="masthead">
  ${kicker}
  <h1>${esc(title)}</h1>${subtitle ? `\n  <p class="sub">${esc(subtitle)}</p>` : ''}
  ${renderStats(stats)}
</header>`

  const state = { cards: [] }
  const body = sections.length
    ? sections.map((section, i) => renderSection(section, i, state)).join('\n\n')
    : `  <section class="sec"><div class="sec-head"><span class="sec-no">—</span><h2>今天没有条目</h2></div></section>`

  const nav = renderNav(sections)
  const html = [header, nav, body, renderFooter(digest, cfg), renderReader(state.cards)]
    .filter(Boolean)
    .join('\n\n')

  return TEMPLATE.replace('{{TOKENS}}', TOKENS)
    .replace('{{TITLE}}', esc(`${title} · ${digest.date ?? ''}`))
    .replace('{{BODY}}', html)
}

export default render
