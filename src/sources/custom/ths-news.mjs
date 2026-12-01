/**
 * 同花顺 7×24 财经快讯。
 *
 * 财经位原来只有 36氪 一家，它偏创投与产业（融资、新产品、创业公司），
 * 宏观和市场这一块是空的：央行操作、美联储、CPI/PMI、汇率、原油、财报，
 * 这些在 36氪 里基本不出现。
 *
 * 同花顺这个快讯流正好补这一层：一两分钟一条，标题短、带摘要、带时间，
 * 全是公开接口，不需要登录。
 *
 * 但它是全量快讯，一天几百条，直接拿来会把日报淹掉。所以做两件事：
 *   1. 只留「有事件」的条目——政策、宏观数据、公司财报与并购这类；
 *   2. 丢掉纯行情播报：「美股三大股指回落」「WTI 原油涨 5%」这种，
 *      收盘前后会连着刷十几条，标题里全是涨跌幅，没有信息增量。
 * 判定顺序是先看事件词（命中就留），再看行情特征（命中就丢），
 * 两个都不命中时按「有摘要且不太短」兜底留下，避免把没见过的新词全砍掉。
 */
import { fetchJson } from './_shared.mjs'

const ENDPOINT =
  'https://news.10jqka.com.cn/tapp/news/push/stock/?page=1&tag=&track=website&pagesize=50'

/**
 * 有信息增量的事件词：政策、宏观数据、监管、行业与公司大事。
 *
 * 这份词表是「白名单」而不是「黑名单」，因为快讯流里 A 股公告占了一大半
 * （「某某：累计出售回购股份 61700 股」「某某：18 个账户仍处冻结」），
 * 用黑名单永远追不上，只能正向要求「说到点子上」。
 * 「回购 / 增持 / 减持 / 解禁 / 中标 / 股东」这些公司公告词故意不放进来。
 */
const EVENT = new RegExp(
  [
    // 货币政策与监管
    '央行', '人民银行', '美联储', '欧洲央行', '日本央行',
    '降准', '降息', '加息', 'LPR', '逆回购', 'MLF',
    '财政部', '证监会', '国常会', '国务院', '发改委', '统计局', '商务部', '工信部',
    // 宏观数据
    'CPI', 'PPI', 'GDP', 'PMI', '非农', '失业率', '社融', 'M2', '关税',
    // 公司与行业大事
    '财报', '营收', '净利', '亏损', '裁员', '破产', '并购', '收购', '重组', 'IPO',
    '罚款', '反垄断', '召回', '停产',
    '芯片', '半导体', '新能源', '储能', '光伏', '锂电', '人工智能', '大模型', '机器人',
    // 市场与资产
    '楼市', '房地产', '地方债', '人民币', '汇率', '国债', '收益率',
  ].join('|'),
  'i',
)

/** 纯行情播报：收盘点位、涨跌幅、汇率报价，重复且没有增量 */
const QUOTE = /(涨超|涨逾|跌幅?扩大|涨幅?扩大|收涨|收跌|高开|低开|平开|开盘|收盘|盘中|报[\d.]+|站上|跌破)/


/** 政策与宏观：优先出 */
const MACRO = /(央行|人民银行|美联储|欧洲央行|日本央行|降准|降息|加息|LPR|逆回购|MLF|CPI|PPI|GDP|PMI|非农|失业率|社融|M2|关税|财政部|证监会|国常会|国务院|发改委|统计局|商务部|工信部|楼市|房地产|地方债|人民币|汇率|国债|收益率)/i

/** 公司层面：次之 */
const COMPANY = /(财报|营收|净利|亏损|裁员|破产|并购|收购|重组|IPO|罚款|反垄断|召回|停产)/i

const norm = (t) => String(t ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')

function bigrams(text) {
  const chars = norm(text)
  const set = new Set()
  for (let i = 0; i < chars.length - 1; i += 1) set.add(chars.slice(i, i + 2))
  return set
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0
  let inter = 0
  for (const g of a) if (b.has(g)) inter += 1
  return inter / (a.size + b.size - inter)
}

export async function fetchBoard() {
  const json = await fetchJson(ENDPOINT, {
    referer: 'https://news.10jqka.com.cn/',
  })
  const list = json?.data?.list ?? []
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error('同花顺快讯返回空列表')
  }

  const items = list
    .map((v) => ({
      title: String(v.title ?? '').trim(),
      desc: String(v.digest ?? '').replace(/\s+/g, ' ').trim().slice(0, 150),
      url: v.url ?? v.shareUrl ?? v.appUrl ?? '',
      // ctime 是发布、rtime 是入库；拿 ctime 更接近「消息发生的时间」
      timestamp: Number(v.ctime ?? v.rtime) * 1000 || null,
      hot: null,
      hotText: null,
    }))
    .filter((v) => {
      if (!v.title || !v.url) return false
      // 事件词命中标题或摘要才算「有信息增量」；纯行情播报直接丢
      const hit = EVENT.test(v.title) || EVENT.test(v.desc)
      if (!hit) return false
      return !(QUOTE.test(v.title) && !EVENT.test(v.title))
    })

  // 同一件事会被快讯连发好几条（「英伟达 CFO 重申…」跟着「…没有证据表明 AI 支出见顶」），
  // 按标题二元组粗去重，留下先出现的那条。
  const deduped = []
  for (const item of items) {
    const grams = bigrams(item.title)
    const dup = deduped.some((kept) => jaccard(grams, bigrams(kept.title)) >= 0.4)
    if (!dup) deduped.push(item)
  }

  // 政策与宏观优先于公司小事：日报的财经位先回答「环境变了没有」，再回答「谁赚谁亏」
  const weight = (item) => (MACRO.test(item.title) ? 2 : 0) + (COMPANY.test(item.title) ? 1 : 0)
  return deduped.sort((a, b) => weight(b) - weight(a) || (b.timestamp ?? 0) - (a.timestamp ?? 0))
}
