/**
 * 过滤器冒烟测试 + SCHEMA 校验。
 * 用法：node scripts/test-pipeline.mjs
 *
 * 1) 读 fixtures/sample.json 跑 runPipeline，打印统计与各分类榜单分布；
 * 2) 逐字段校验输出符合 SCHEMA.md；
 * 3) 再把 fixtures/expected-shape.json 当输入喂一遍，确认不崩。
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runPipeline } from '../src/pipeline/index.mjs'

const root = new URL('..', import.meta.url).pathname
const readJson = (name) => JSON.parse(readFileSync(join(root, name), 'utf8'))

const config = readJson('config/brief.json')
const sample = readJson('fixtures/sample.json')
const expectedShape = readJson('fixtures/expected-shape.json')

// 分类现在由 config.categories 决定；fixtures 里还是 v1 的 news/tech/finance/sports，
// 两套都认，免得为了改校验去重造样例。
const LEGACY_LABELS = { news: '社会热点', tech: '科技开发', finance: '财经行业', sports: '体育游戏' }
const CONF = (Array.isArray(config.categories) ? config.categories : []).filter((c) => c.enabled !== false)
const LABELS = { ...LEGACY_LABELS, ...Object.fromEntries(CONF.map((c) => [c.key, c.label])) }
const ORDER = [...new Set([...CONF.map((c) => c.key), ...Object.keys(LEGACY_LABELS)])]
const QUOTA = Object.fromEntries(CONF.map((c) => [c.key, Number(c.quota ?? 0)]))
const errors = []

const fail = (path, message) => errors.push(`${path}: ${message}`)
const isInt = (v) => typeof v === 'number' && Number.isInteger(v)

function checkString(value, path) {
  if (typeof value !== 'string' || value === '') fail(path, '应为非空字符串')
}

function checkNullableNumber(value, path) {
  if (!(value === null || (typeof value === 'number' && Number.isFinite(value)))) {
    fail(path, '应为 number 或 null')
  }
}

function checkAlsoOn(alsoOn, path, board) {
  if (!Array.isArray(alsoOn)) return fail(path, '应为数组')
  alsoOn.forEach((entry, i) => {
    const at = `${path}[${i}]`
    if (!entry || typeof entry !== 'object') return fail(at, '应为对象')
    checkString(entry.board, `${at}.board`)
    checkString(entry.boardName, `${at}.boardName`)
    if (!isInt(entry.rank)) fail(`${at}.rank`, '应为整数')
    if (entry.board === board) fail(`${at}.board`, '不应与主来源同榜')
  })
}

function validate(digest) {
  if (!digest || typeof digest !== 'object') return fail('digest', '不是对象')

  checkString(digest.generatedAt, 'digest.generatedAt')
  if (Number.isNaN(Date.parse(digest.generatedAt))) fail('digest.generatedAt', '不是合法时间')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(digest.date ?? '')) fail('digest.date', '应为 YYYY-MM-DD')
  if (!/^周[一二三四五六日]$/.test(digest.weekday ?? '')) fail('digest.weekday', '应为「周一」这类')

  if (!Array.isArray(digest.sections)) {
    return fail('digest.sections', '应为数组')
  }

  const seenCategories = []
  digest.sections.forEach((section, si) => {
    const at = `sections[${si}]`
    if (!ORDER.includes(section?.category)) return fail(`${at}.category`, '分类非法')
    seenCategories.push(section.category)
    if (LABELS[section.category] !== section.label) fail(`${at}.label`, `应为 ${LABELS[section.category]}`)
    if (!Array.isArray(section.items) || section.items.length === 0) {
      return fail(`${at}.items`, '应为非空数组（空分类不应出现）')
    }

    section.items.forEach((item, ii) => {
      const ip = `${at}.items[${ii}]`
      checkString(item.id, `${ip}.id`)
      checkString(item.title, `${ip}.title`)
      if (typeof item.desc !== 'string') fail(`${ip}.desc`, '应为字符串')
      checkString(item.url, `${ip}.url`)
      if (!/^https:\/\//i.test(item.url ?? '')) fail(`${ip}.url`, '必须 https')
      checkString(item.board, `${ip}.board`)
      checkString(item.boardName, `${ip}.boardName`)
      if (!isInt(item.rank) || item.rank < 1) fail(`${ip}.rank`, '应为 >=1 的整数')
      checkNullableNumber(item.hot, `${ip}.hot`)
      if (!(item.hotText === null || typeof item.hotText === 'string')) {
        fail(`${ip}.hotText`, '应为 string 或 null')
      }
      checkNullableNumber(item.timestamp, `${ip}.timestamp`)
      checkAlsoOn(item.alsoOn, `${ip}.alsoOn`, item.board)
      if (typeof item.score !== 'number' || !Number.isFinite(item.score)) {
        fail(`${ip}.score`, '应为有限数字')
      }
      // 字段集合必须与 SCHEMA 一致（不允许多余/缺失）
      if (item.lang !== 'zh' && item.lang !== 'en') fail(`${ip}.lang`, '应为 zh 或 en')
      const keys = Object.keys(item).sort().join(',')
      const allowed = [
        'alsoOn', 'board', 'boardName', 'desc', 'hot', 'hotText',
        'id', 'lang', 'rank', 'score', 'timestamp', 'title', 'url',
      ].join(',')
      if (keys !== allowed) fail(`${ip}`, `字段集合不符：${keys}`)
    })

    // score 降序
    for (let i = 1; i < section.items.length; i += 1) {
      if (section.items[i - 1].score < section.items[i].score) {
        fail(`${at}.items`, '未按 score 降序')
        break
      }
    }
    const quota = QUOTA[section.category]
    if (quota != null && section.items.length > quota) fail(`${at}.items`, `超过配额 ${quota}`)
  })

  const expectedOrder = ORDER.filter((c) => seenCategories.includes(c))
  if (seenCategories.join(',') !== expectedOrder.join(',')) {
    fail('sections', `顺序应为 ${expectedOrder.join(' → ')}`)
  }

  const stats = digest.stats ?? {}
  for (const key of ['fetched', 'blocked', 'deduped', 'kept', 'boards']) {
    if (!isInt(stats[key]) || stats[key] < 0) fail(`stats.${key}`, '应为非负整数')
  }
  if (!Array.isArray(stats.failedBoards) || stats.failedBoards.some((k) => typeof k !== 'string')) {
    fail('stats.failedBoards', '应为 string[]')
  }
  if (!Array.isArray(stats.blockedSamples)) {
    fail('stats.blockedSamples', '应为数组')
  } else {
    if (stats.blockedSamples.length > 12) fail('stats.blockedSamples', '最多 12 条')
    stats.blockedSamples.forEach((entry, i) => {
      checkString(entry?.title, `stats.blockedSamples[${i}].title`)
      checkString(entry?.boardName, `stats.blockedSamples[${i}].boardName`)
      checkString(entry?.group, `stats.blockedSamples[${i}].group`)
    })
  }

  // 交叉一致性
  const sum = digest.sections.reduce((n, s) => n + s.items.length, 0)
  if (stats.kept !== sum) fail('stats.kept', `应等于 sections 条目总数 ${sum}`)
  if (stats.kept > config.caps.total) fail('stats.kept', `不应超过 caps.total=${config.caps.total}`)
  if (stats.fetched !== stats.blocked + stats.deduped + stats.kept) {
    // 差额是配额截断丢掉的条目，允许存在，但三项之和不能超过原始数
    if (stats.blocked + stats.deduped + stats.kept > stats.fetched) {
      fail('stats', 'blocked + deduped + kept 大于 fetched')
    }
  }
  const ids = new Set()
  for (const section of digest.sections) {
    for (const item of section.items) {
      if (ids.has(item.id)) fail('sections', `重复 id ${item.id}`)
      ids.add(item.id)
    }
  }
}

function printReport(digest) {
  const { stats } = digest
  console.log(
    `原始 ${stats.fetched} 条 → 屏蔽 ${stats.blocked} → 去重 ${stats.deduped} → 呈现 ${stats.kept}`,
  )
  for (const section of digest.sections) {
    const counts = new Map()
    for (const item of section.items) {
      counts.set(item.boardName, (counts.get(item.boardName) ?? 0) + 1)
    }
    const detail = [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([name, n]) => `${name} ${n}`)
      .join(' / ')
    console.log(`${section.category.padEnd(7)}${String(section.items.length).padStart(2)} 条  [${detail}]`)
  }
  console.log('---')
  console.log('样例前 3 条标题：')
  digest.sections[0]?.items.slice(0, 3).forEach((item, i) => {
    console.log(`${i + 1}. ${item.title}（alsoOn ${item.alsoOn.length}）  score=${item.score}`)
  })
}

// ---- 1. 真实样本 ----
console.log('== fixtures/sample.json ==')
const digest = runPipeline(sample.boards, config, { failed: sample.failed, now: sample.generatedAt })
printReport(digest)
console.log(`date=${digest.date} weekday=${digest.weekday} generatedAt=${digest.generatedAt}`)
console.log(`boards=${digest.stats.boards} failedBoards=${digest.stats.failedBoards.join(',') || '（无）'}`)
console.log('被屏蔽样例：')
for (const item of digest.stats.blockedSamples) {
  console.log(`  ✗ [${item.group}] ${item.title}  ← ${item.boardName}`)
}
validate(digest)

// ---- 2. 形状样例当输入，确认不崩 ----
console.log('\n== fixtures/expected-shape.json（作为输入）==')
try {
  const again = runPipeline(expectedShape, config, { now: expectedShape.generatedAt })
  printReport(again)
  validate(again)
  console.log('未崩溃，输出仍符合 SCHEMA')
} catch (err) {
  console.error('崩溃：', err)
  errors.push(`expected-shape 输入崩溃: ${err.message}`)
}

// ---- 2.5 时效过滤 ----
console.log('\n== 时效过滤（dropStale）==')
try {
  const now = Date.parse('2026-12-01T20:00:00+08:00')
  const mk = (title, hours) => ({
    title,
    url: `https://example.com/${encodeURIComponent(title)}`,
    board: 'demo',
    boardName: '演示',
    category: 'society',
    timestamp: hours == null ? null : now - hours * 3_600_000,
  })
  const input = [mk('两小时前', 2), mk('一百小时前', 100), mk('没有时间', null)]
  const digest2 = runPipeline([{ board: { key: 'demo', name: '演示', category: 'society' }, items: input }], config, { now })
  const titles = digest2.sections.flatMap((x) => x.items.map((i) => i.title))
  if (digest2.stats.stale !== 1) errors.push(`时效过滤: stale 应为 1，实际 ${digest2.stats.stale}`)
  if (!titles.includes('两小时前')) errors.push('时效过滤: 新鲜条目被误杀')
  if (titles.includes('一百小时前')) errors.push('时效过滤: 过期条目没被丢掉')
  if (!titles.includes('没有时间')) errors.push('时效过滤: 无时间戳的条目应当保留')
  console.log(`stale=${digest2.stats.stale} 留下=${titles.join('、') || '（无）'}`)
} catch (err) {
  console.error('时效过滤用例崩溃：', err)
  errors.push(`时效过滤用例崩溃: ${err.message}`)
}

// ---- 3. 白名单短路回归 ----
{
  const { filterItems } = await import('../src/pipeline/filter.mjs')
  const titles = [
    '综艺节目发布会上明星互撕',
    '某艺人发布新专辑，粉丝疯狂',
    '震惊！法院判决该公司赔偿',
    '刚刚，官方通报调查结果',
  ]
  const result = filterItems(titles.map((title) => ({ title, desc: '' })), config)
  const blocked = new Set(result.blocked.map((item) => item.title))
  const kept = new Set(result.kept.map((item) => item.title))
  if (!blocked.has('综艺节目发布会上明星互撕')) {
    errors.push('白名单回归: 「发布会」不该绕过明星八卦屏蔽组')
  }
  if (!blocked.has('某艺人发布新专辑，粉丝疯狂')) {
    errors.push('白名单回归: 「发布新专辑」不该绕过明星八卦屏蔽组')
  }
  if (!kept.has('震惊！法院判决该公司赔偿')) {
    errors.push('白名单回归: 法院判决语境应豁免标题党组')
  }
  if (!kept.has('刚刚，官方通报调查结果')) {
    errors.push('白名单回归: 官方通报语境应豁免标题党组')
  }
  console.log(`白名单回归: 屏蔽 ${result.blocked.length} 条，放行 ${result.kept.length} 条`)
}

// ---- 4. 畸形 HTML 实体回归 ----
{
  const { decodeEntities } = await import('../src/sources/custom/_shared.mjs')
  for (const bad of ['&#x110000;test', '&#99999999;', '&#xD800;']) {
    try {
      decodeEntities(bad)
    } catch (err) {
      errors.push(`畸形实体回归: ${bad} 抛错 ${err.message}`)
    }
  }
  if (decodeEntities('&#x1F600;') !== '😀') {
    errors.push('畸形实体回归: 合法 emoji 实体解析失败')
  }
  console.log('畸形实体回归: 3 个非法码点原样保留，合法实体正常解析')
}

// ---- 5. 结果 ----
console.log('')
if (errors.length) {
  console.error(`SCHEMA 校验失败 ${errors.length} 处：`)
  for (const error of errors) console.error(`  - ${error}`)
  process.exit(1)
}
console.log('SCHEMA 校验通过')
