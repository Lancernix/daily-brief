/**
 * 极客公园：改用官方 RSS，并用 curl 取。
 *
 * 原来走 dailyhot-api 的 geekpark 路由，它抓站点页面，而 geekpark.net 现在对无
 * referer 的请求直接回 403（110 字节的拦截页），走代理也一样，于是源在构建时
 * 静默失败，科技那栏凭空少三分之一。
 *
 * 站点自己的 RSS（https://www.geekpark.net/rss）没有这层拦截。但它对 Node 的
 * fetch 不友好——同样的 URL，curl 200、1 秒内返回，node fetch 十五秒也不回
 * （TLS 指纹或 HTTP/2 协商的差异，不是网络问题，加 --dns-result-order=ipv4first
 * 也没用）。所以这里跟 _shared.mjs 的 fetchViaProxy 学：用 curl 子进程取，
 * 只是不加 -x，走直连。
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { parseFeed } from './_rss.mjs'
import { UA } from './_shared.mjs'

const run = promisify(execFile)
const FEED = 'https://www.geekpark.net/rss'

async function fetchDirect(url, timeoutMs = 45_000) {
  const { stdout } = await run(
    'curl',
    [
      '-sS',
      '-f',
      '-L',
      '--compressed',
      '--max-time',
      String(Math.round(timeoutMs / 1000)),
      '-A',
      UA,
      '-H',
      'accept: application/rss+xml,application/xml;q=0.9,*/*;q=0.8',
      url,
    ],
    { maxBuffer: 16 * 1024 * 1024 },
  )
  return stdout
}

export async function fetchBoard() {
  const xml = await fetchDirect(FEED)
  const items = parseFeed(xml).slice(0, 25)
  if (items.length < 3) throw new Error(`${FEED} 只解析出 ${items.length} 条`)
  return items
}
