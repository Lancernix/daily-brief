import { makeRssFetcher } from './_rss.mjs'
export const fetchBoard = makeRssFetcher({ feed: 'https://feeds.bbci.co.uk/zhongwen/simp/rss.xml' })
