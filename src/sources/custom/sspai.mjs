/**
 * 少数派：改用官方 RSS 的最新文章流。
 *
 * 原来走 dailyhot-api 的 sspai 路由，它取的是「推荐/热门」，一篇黑五优惠能挂四五天，
 * 于是每天都被时效过滤整批判掉（实测 107 小时、125 小时），科技分类里这个源等于不存在。
 *
 * 少数派自己的 RSS（https://sspai.com/feed）按发布时间倒序，直连可达、不需要代理。
 * 代价是 RSS 只给摘要不给正文，但日报只需要标题 + 链接 + 时间，够用。
 */
import { makeRssFetcher } from './_rss.mjs'

export const fetchBoard = makeRssFetcher({ feed: 'https://sspai.com/feed', viaProxy: false, limit: 20 })
