// The packed @kamin/bridge-client on its own: npm pack, install the tarballs
// into a clean project outside the repository with a home of its own, type-check
// the headless example against the public entry only, then run it as a separate
// process against a real Bridge server with a scripted ChatGPT engine.
import { port } from './session-codex-fixture.test-support'
import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterAll, expect, it } from 'vitest'

const run = promisify(execFile)
const packScript = fileURLToPath(new URL('../../../../packages/client/scripts/pack.mjs', import.meta.url))
const root = mkdtempSync(path.join(os.tmpdir(), 'bridge-client-consumer-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

it('runs the headless example from a clean folder with only the packed package', async () => {
  const home = path.join(root, 'home')
  const isolated = {
    PATH: process.env.PATH ?? '',
    SystemRoot: process.env.SystemRoot ?? '',
    HOME: home,
    USERPROFILE: home,
  }
  const packed = await run(process.execPath, [packScript, path.join(root, 'out')], {
    env: { ...isolated, ...(process.env.npm_execpath ? { npm_execpath: process.env.npm_execpath } : {}) },
    maxBuffer: 16 * 1024 * 1024,
  })
  const { consumer, runner } = JSON.parse(packed.stdout.trim().split('\n').at(-1)!) as {
    consumer: string
    runner: string
  }
  const result = await run(process.execPath, [runner, `http://127.0.0.1:${port}`, 'tok-a', '/work/project', 'codex'], {
    cwd: consumer,
    env: isolated,
  })
  const headless = JSON.parse(result.stdout) as {
    receipts: { text: string; state: string }[]
    sessions: string[]
    conversationId: string | null
    history: unknown[]
    listenerErrors: string[]
  }
  expect(headless.receipts.map((row) => [row.text, row.state])).toEqual([
    ['Hello from a script', 'read'],
    ['And once more after a reconnect', 'read'],
  ])
  expect(headless.conversationId).toEqual(expect.any(String))
  expect(headless.sessions).toHaveLength(3)
  expect(JSON.stringify(headless.history)).toContain('And once more after a reconnect')
  expect(headless.listenerErrors).toEqual([])
}, 240_000)
