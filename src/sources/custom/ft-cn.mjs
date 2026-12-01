import { makeRssFetcher } from './_rss.mjs'
export const fetchBoard = makeRssFetcher({ feed: 'https://www.ftchinese.com/rss/news' })
