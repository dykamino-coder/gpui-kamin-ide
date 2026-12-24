// The image runs the built server (build.mjs) beside package.json, dist/dashboard
// and src/cli-mod only. This lays the same files out and runs them without tsx.
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { APP_ROOT } from './core/utils/app-root'

const image = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-image-'))
const run = (...args: string[]) => execFileSync(process.execPath, args, { cwd: image, encoding: 'utf8', stdio: 'pipe' })

// The image has node_modules beside the build; here npm packages, and only
// they, resolve from the checkout.
const manifest = path.join(APP_ROOT, 'package.json')
const dependencies = `import { registerHooks } from 'node:module'
registerHooks({ resolve: (name, context, next) =>
  next(name, /^(@(?!kamin)|[a-z])/.test(name) && !name.startsWith('file:') && context.parentURL?.includes('/dist/server/')
    ? { ...context, parentURL: ${JSON.stringify(pathToFileURL(manifest).href)} } : context) })`

beforeAll(() => {
  run(path.join(APP_ROOT, 'build.mjs'), path.join(image, 'dist/server'))
  fs.copyFileSync(manifest, path.join(image, 'package.json'))
  fs.writeFileSync(path.join(image, 'dependencies.mjs'), dependencies)
}, 60_000)
afterAll(() => fs.rmSync(image, { recursive: true, force: true }))

it('starts from the built file and reads its version from the package beside it', () => {
  const { version } = JSON.parse(fs.readFileSync(manifest, 'utf8'))
  const help = run('--import', './dependencies.mjs', 'dist/server/claude-bridge.mjs', '--help')
  expect(help).toContain(`open-claude-bridge v${version}`)
}, 60_000)

it('leaves no Bridge package or source file to be found at run time', () => {
  const built = fs.readFileSync(path.join(image, 'dist/server/claude-bridge.mjs'), 'utf8')
  expect(built).not.toMatch(/(?:from|import\()\s*["'](?:@kamin\/|\.)/)
  // A path relative to a source module names nothing beside the built file.
  expect(built).not.toMatch(/new URL\(\s*["']\.[^)]*import\.meta/)
})

it('has the thread of a search by regular expression beside the server', async () => {
  const thread = 'regex-worker.mjs'
  expect(fs.readFileSync(path.join(image, 'dist/server/claude-bridge.mjs'), 'utf8')).toContain(thread)
  const worker = new Worker(path.join(image, 'dist/server', thread), {
    workerData: { pattern: /b+/gi, context: 1 },
    execArgv: [],
  })
  try {
    const [found] = await Promise.all([once(worker, 'message'), worker.postMessage('a BB c')])
    expect(JSON.stringify(found)).toContain('BB')
  } finally {
    await worker.terminate()
  }
}, 20_000)
