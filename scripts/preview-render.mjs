/**
 * 本地预览：fixtures/expected-shape.json -> render() -> output/preview.html
 * 用法：node scripts/preview-render.mjs
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { render } from '../src/render.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const digest = JSON.parse(await readFile(resolve(root, 'fixtures/expected-shape.json'), 'utf8'))
const config = JSON.parse(await readFile(resolve(root, 'config/brief.json'), 'utf8'))

const html = render(digest, config)

await mkdir(resolve(root, 'output'), { recursive: true })
const outFile = resolve(root, 'output/preview.html')
await writeFile(outFile, html, 'utf8')

console.log(`✓ ${outFile}  (${(Buffer.byteLength(html) / 1024).toFixed(1)} KB)`)
