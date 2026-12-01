#!/usr/bin/env node
/**
 * 开发用启动脚本：`node scripts/dev-server.mjs [--port 4310] [--host 127.0.0.1]`
 *
 * 和 `node src/server/index.mjs` 的区别只有两点：显式打印启动参数、收到信号时优雅退出。
 */

import { startServer } from '../src/server/index.mjs'

function argOf(name) {
  const index = process.argv.indexOf(name)
  if (index >= 0 && process.argv[index + 1]) return process.argv[index + 1]
  const prefixed = process.argv.find((arg) => arg.startsWith(`${name}=`))
  return prefixed ? prefixed.slice(name.length + 1) : undefined
}

const portArg = argOf('--port') ?? process.env.PORT
const hostArg = argOf('--host') ?? process.env.HOST

const startedAt = Date.now()

try {
  const { server, port, host } = await startServer({
    port: portArg ? Number(portArg) : undefined,
    host: hostArg || undefined,
  })

  console.log(`   pid ${process.pid} · 启动耗时 ${Date.now() - startedAt}ms`)
  console.log(`   健康检查 http://${host}:${port}/api/health`)
  console.log('')

  let closing = false
  const shutdown = (signal) => {
    if (closing) return
    closing = true
    console.log(`\n收到 ${signal}，等待在途请求结束后退出…`)
    server.close(() => {
      console.log('已停止。')
      process.exit(0)
    })
    // 长轮询/慢连接兜底
    setTimeout(() => {
      console.log('超时强退。')
      process.exit(0)
    }, 5_000).unref()
  }

  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('SIGTERM', () => shutdown('SIGTERM'))
} catch (err) {
  console.error(`❌ 启动失败：${err.message}`)
  process.exit(1)
}
