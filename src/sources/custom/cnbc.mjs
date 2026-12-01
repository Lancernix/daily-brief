import { makeRssFetcher } from './_rss.mjs'
export const fetchBoard = makeRssFetcher({ feed: 'https://www.cnbc.com/id/10000664/device/rss/rss.html' })
