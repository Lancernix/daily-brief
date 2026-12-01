import { makeRssFetcher } from './_rss.mjs'
export const fetchBoard = makeRssFetcher({ feed: 'https://www.aljazeera.com/xml/rss/all.xml' })
