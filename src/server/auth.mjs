/**
 * 口令与会话。
 *
 * - 口令用 scrypt 派生后存 config/auth.json（0600，不进版本库）
 * - 会话是 HMAC-SHA256 签名的 Cookie，值形如 `${exp}.${sig}`，exp 为毫秒时间戳
 * - 全部基于 node:crypto，零依赖
 */

import { readFileSync, writeFileSync, existsSync, chmodSync, mkdirSync } from 'node:fs'
import { randomBytes, scryptSync, timingSafeEqual, createHmac } from 'node:crypto'
import { dirname, join } from 'node:path'

import { ROOT } from '../build.mjs'

export const AUTH_PATH = join(ROOT, 'config', 'auth.json')
export const COOKIE_NAME = 'brief_session'

const KEY_LEN = 64
const SALT_BYTES = 16
const SECRET_BYTES = 32
const PASSWORD_LENGTH = 12
/** 去掉了 0/O/1/l/I 这类肉眼易混字符，方便手抄 */
const PASSWORD_CHARS = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'

let cached = null

function hashPassword(password, salt) {
  return scryptSync(String(password), salt, KEY_LEN).toString('hex')
}

function makeAuth(password) {
  const salt = randomBytes(SALT_BYTES).toString('hex')
  return {
    salt,
    hash: hashPassword(password, salt),
    secret: randomBytes(SECRET_BYTES).toString('hex'),
    createdAt: new Date().toISOString(),
  }
}

function writeAuth(auth) {
  mkdirSync(dirname(AUTH_PATH), { recursive: true })
  writeFileSync(AUTH_PATH, `${JSON.stringify(auth, null, 2)}\n`, { mode: 0o600 })
  try {
    chmodSync(AUTH_PATH, 0o600)
  } catch {
    /* 某些文件系统不支持，忽略 */
  }
}

export function randomPassword() {
  const bytes = randomBytes(PASSWORD_LENGTH)
  let out = ''
  for (let i = 0; i < PASSWORD_LENGTH; i++) {
    out += PASSWORD_CHARS[bytes[i] % PASSWORD_CHARS.length]
  }
  return out
}

/**
 * 读取 auth.json；不存在时用 BRIEF_PASSWORD 或随机口令生成，并醒目打印一次。
 * @returns {{salt: string, hash: string, secret: string, createdAt: string, generated?: boolean}}
 */
export function ensureAuth() {
  if (cached) return cached

  if (existsSync(AUTH_PATH)) {
    try {
      const auth = JSON.parse(readFileSync(AUTH_PATH, 'utf8'))
      if (!auth?.salt || !auth?.hash || !auth?.secret) {
        throw new Error('auth.json 缺少 salt/hash/secret 字段')
      }
      cached = auth
      return cached
    } catch (err) {
      console.error(`⚠️  config/auth.json 读取失败（${err.message}），将重新生成`)
    }
  }

  const fromEnv = process.env.BRIEF_PASSWORD
  const password = fromEnv || randomPassword()
  const auth = makeAuth(password)
  writeAuth(auth)
  cached = auth

  console.log('')
  console.log('🔑 初始口令：' + password)
  if (fromEnv) {
    console.log('   （来自环境变量 BRIEF_PASSWORD，已写入 config/auth.json）')
  } else {
    console.log('   （随机生成，已写入 config/auth.json，权限 0600；忘了就删掉该文件重启）')
  }
  console.log('')

  return auth
}

/**
 * @param {string} password 用户输入的口令
 * @returns {boolean}
 */
export function verifyPassword(password) {
  if (typeof password !== 'string' || password === '') return false
  const auth = ensureAuth()
  let actual
  try {
    actual = Buffer.from(hashPassword(password, auth.salt), 'hex')
  } catch {
    return false
  }
  const expected = Buffer.from(auth.hash, 'hex')
  if (actual.length !== expected.length) return false
  return timingSafeEqual(actual, expected)
}

/**
 * @param {string} exp 毫秒时间戳字符串
 * @returns {string} hex 签名
 */
function sign(secret, exp) {
  return createHmac('sha256', secret).update(exp).digest('hex')
}

/**
 * 生成新的会话 Cookie 值（不含 Cookie 属性）。
 * @param {number} days 有效天数
 * @returns {string}
 */
export function createSession(days = 30) {
  const auth = ensureAuth()
  const exp = String(Date.now() + Math.max(1, Number(days) || 30) * 86400_000)
  return `${exp}.${sign(auth.secret, exp)}`
}

/**
 * @param {string|undefined} value Cookie 里的 brief_session 值
 * @returns {boolean}
 */
export function verifySession(value) {
  if (typeof value !== 'string' || value === '') return false
  const dot = value.indexOf('.')
  if (dot <= 0 || dot === value.length - 1) return false

  const exp = value.slice(0, dot)
  const sig = value.slice(dot + 1)
  if (!/^\d{10,16}$/.test(exp)) return false
  if (!/^[0-9a-f]{64}$/.test(sig)) return false
  if (Number(exp) <= Date.now()) return false

  const auth = ensureAuth()
  const expected = Buffer.from(sign(auth.secret, exp), 'hex')
  const actual = Buffer.from(sig, 'hex')
  if (actual.length !== expected.length) return false
  return timingSafeEqual(actual, expected)
}

/**
 * 解析 Cookie 头为普通对象。同名 Cookie 取第一个。
 * @param {string|undefined} header
 * @returns {Record<string, string>}
 */
export function parseCookies(header) {
  const out = {}
  if (typeof header !== 'string' || header === '') return out
  for (const part of header.split(';')) {
    const index = part.indexOf('=')
    if (index < 0) continue
    const key = part.slice(0, index).trim()
    if (!key || key in out) continue
    const raw = part.slice(index + 1).trim()
    try {
      out[key] = decodeURIComponent(raw)
    } catch {
      out[key] = raw
    }
  }
  return out
}

/**
 * 请求是否已登录。
 * @param {import('node:http').IncomingMessage} req
 * @returns {boolean}
 */
export function isAuthenticated(req) {
  const cookies = parseCookies(req.headers.cookie)
  return verifySession(cookies[COOKIE_NAME])
}

/**
 * 生成 Set-Cookie 的值。maxAgeSeconds 为 0 时表示清除。
 * @param {string} value
 * @param {number} maxAgeSeconds
 * @returns {string}
 */
export function sessionCookie(value, maxAgeSeconds) {
  const parts = [
    `${COOKIE_NAME}=${value}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  ]
  return parts.join('; ')
}

/**
 * 清除会话的 Set-Cookie 值。
 * @returns {string}
 */
export function clearSessionCookie() {
  return `${sessionCookie('', 0)}; Expires=Thu, 01 Jan 1970 00:00:00 GMT`
}

/** 仅供测试/调试：丢弃内存缓存 */
export function resetAuthCache() {
  cached = null
}
