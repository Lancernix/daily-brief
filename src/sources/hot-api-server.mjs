/**
 * dailyhot-api 的宿主子进程。
 *
 * 为什么不直接在主进程里 import：这个库会同时挂 NodeCache 和 Redis，连不上就每次
 * 打一条 error；它还会把一堆 INFO 打到 stdout，把构建输出和自己的日志都埋掉。
 * 进程隔离之后，它的输出统一进 logs/hot-api.log，主进程只负责 HTTP 调用。
 *
 * 父进程一退出，IPC 通道断开，这里跟着退出，不会留下孤儿进程。
 */
process.on('disconnect', () => process.exit(0))
process.env.USE_LOG_FILE ??= 'false'

const port = Number(process.argv[2] ?? 6688)
const { default: serveHotApi } = await import('dailyhot-api')
await serveHotApi(port)
