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

function renderMeta(item) {
  const parts = []
  if (item.boardName) parts.push(`<span class="src">${esc(item.boardName)}</span>`)
  // 英文源只有 GitHub 趋势一家，标出来免得跟中文条目混读
  if (item.lang === 'en') parts.push('<span class="lang">EN</span>')
  if (rankText(item.rank)) parts.push(`<span>${esc(rankText(item.rank))}</span>`)
  if (item.hotText) parts.push(`<span>${esc(item.hotText)}</span>`)

  const meta = parts.join('<span class="sep">·</span>')

  const also = Array.isArray(item.alsoOn) ? item.alsoOn.filter(Boolean) : []
  if (!also.length) return `<span class="meta">${meta}</span>`

  // 悬停提示里列出全部同题来源，标签本身只显示「另有 N 家」
  const tip = also.map((a) => `${a.boardName ?? a.board} ${rankText(a.rank)}`.trim()).join(' · ')
  const label = also.length === 1 ? '另有 1 家' : `另有 ${also.length} 家`
  const lead = meta ? `${meta}<span class="sep">·</span>` : ''
  return `<span class="meta">${lead}<span class="also" tabindex="0" title="${esc(
    tip,
  )}">${esc(label)}</span></span>`
}

function renderItem(item, index) {
  const no = String(index + 1).padStart(2, '0')
  const desc = String(item.desc ?? '').trim()
  return `      <li class="item">
        <a class="it" href="${esc(item.url)}" target="_blank" rel="noopener noreferrer">
          <span class="no" aria-hidden="true">${no}</span>
          <span class="item-body">
            <span class="t">${esc(item.title)}</span>${desc ? `\n            <span class="d">${esc(desc)}</span>` : ''}
            ${renderMeta(item)}
          </span>
          <span class="go" aria-hidden="true">↗</span>
        </a>
      </li>`
}

function renderSection(section, index, total) {
  const items = Array.isArray(section.items) ? section.items : []
  if (!items.length) return ''
  const no = SECTION_NO[index] ?? String(index + 1).padStart(2, '0')
  return `    <section class="pane" id="sec-${esc(section.category)}" data-i="${index}" aria-label="${esc(
    section.label,
  )}">
      <div class="pane-inner">
        <ol class="list">
${items.map((item, i) => renderItem(item, i)).join('\n')}
        </ol>
        <p class="pane-end">${index + 1} / ${total} · 左右滑动切换分类</p>
      </div>
    </section>`
}

/** 顶部分类条：点击或左右滑动切换，一次只显示一类 */
function renderNav(sections) {
  if (!sections.length) return ''
  const links = sections
    .map((section, index) => {
      return `<a class="tab${index === 0 ? ' is-on' : ''}" href="#sec-${esc(section.category)}" data-i="${index}">${esc(
        section.label,
      )}</a>`
    })
    .join('\n      ')
  return `<nav class="tabs" id="tabs" aria-label="分类">
      ${links}
    </nav>`
}

function renderFooter(digest, config) {
  const stats = digest.stats ?? {}
  const showBlocked = config?.render?.showBlockedStat !== false
  const samples = Array.isArray(stats.blockedSamples) ? stats.blockedSamples : []
  const generated = clockOf(digest.generatedAt)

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
    : `<p class="pipeline" style="border-bottom:0">没有可展示的样本。</p>`

  const details = Array.isArray(stats.failedDetails) ? stats.failedDetails : []
  const failed = Array.isArray(stats.failedBoards) ? stats.failedBoards : []
  const failLine = details.length
    ? `<span class="fail">没抓到：${details
        .map((d) => `${esc(d.name ?? d.key)}（${esc(d.reason)}）`)
        .join('、')}</span>`
    : failed.length
      ? `<span class="fail">没抓到：${esc(failed.join('、'))}</span>`
      : `<span>榜单全部正常</span>`

  const detailBlock = showBlocked
    ? `  <details>
    <summary>今天被过滤掉了什么<span class="caret" aria-hidden="true"></span></summary>
    <div class="blocked">
      ${list}
    </div>
  </details>`
    : ''

  return `<dialog class="sheet" id="stats-sheet" aria-label="本期记录">
  <div class="sheet-inner">
    <div class="sheet-top">
      <span class="sheet-kicker">本期记录</span>
      <button class="sheet-close" type="button" data-close aria-label="关闭">×</button>
    </div>
    <div class="sheet-body">
${detailBlock}
  <div class="colophon">
    <span>${generated ? `${esc(generated)} 生成` : '生成完毕'}</span>
    <span>${failLine}</span>
    <a href="/settings">配置</a>
  </div>
    </div>
  </div>
</dialog>`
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

  const nav = renderNav(sections)
  const bar = `  <header class="bar">
    <div class="bar-row">
      <span class="bar-date">${esc(digest.date ?? '')} ${esc(digest.weekday ?? '')}</span>${updated ? `<span class="bar-upd">${esc(updated)} 更新</span>` : ''}
      <button class="bar-btn" type="button" id="open-stats">过滤记录</button>
    </div>
    ${nav}
  </header>`

  const panes = sections.length
    ? sections.map((section, i) => renderSection(section, i, sections.length)).join('\n\n')
    : '    <section class="pane"><div class="pane-inner"><p class="pane-end">今天没有条目</p></div></section>'

  const html = `<div class="app">
${bar}
  <div class="pager" id="pager">
${panes}
  </div>
</div>

${renderFooter(digest, cfg)}`

  return TEMPLATE.replace('{{TOKENS}}', TOKENS)
    .replace('{{TITLE}}', esc(`${title} · ${digest.date ?? ''}`))
    .replace('{{BODY}}', html)
}

export default render
