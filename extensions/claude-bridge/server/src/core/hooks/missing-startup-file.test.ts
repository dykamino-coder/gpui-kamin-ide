import 'reflect-metadata'
import { EventEmitter } from 'node:events'
import { spawnSync } from 'node:child_process'
import { afterEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { reportMissingStartupFile } from './bridge-hook-run'
import { onClientLoss } from './client-loss'
import { clearHookNotices, hookNoticeEntries } from './hook-notices'
import type { RegisteredHook } from './types'

const session = { id: 'missing-startup', engine: 'claude', ws: null } as unknown as PtySession
const hook = {
  event: 'SessionStart',
  handler: { type: 'command', command: 'node start.mjs' },
  source: { kind: 'user' },
} as unknown as RegisteredHook
const reported = (stderr: string) =>
  reportMissingStartupFile(session, hook, { stdout: '', stderr, exitCode: 1, outcome: 'error', durationMs: 1 })
const node = (...args: string[]) => spawnSync(process.execPath, args, { encoding: 'utf8' }).stderr

afterEach(() => clearHookNotices(session.id))

it('gives a missing file as the reason only where the program says so', () => {
  for (const stderr of [
    node('./absent-startup.cjs'),
    node('--input-type=module', '-e', "await import('./absent.mjs')"),
    node('-e', "require('fs').readFileSync('./absent.json')"),
    'bash: line 1: ./start.sh: No such file or directory',
    "python3: can't open file '/work/start.py': [Errno 2] No such file or directory",
    'Bridge hook dispatch {"event":"SessionStart"}: spawn C:\\Program Files\\absent.exe ENOENT',
  ])
    expect(reported(stderr), stderr).toBe(true)
  expect(hookNoticeEntries(session.id)).toHaveLength(1)
})

it('takes no reason from the line of the script that Node prints', () => {
  const script = `try { need() } catch (e) { if (e.code === 'ENOENT') skip('no such file or directory'); throw new Error('PLUGIN_ROOT is not set') }`
  const stderr = node('-e', script)
  expect(stderr).toContain('ENOENT')
  expect(stderr).toContain('Error: PLUGIN_ROOT is not set')
  expect(reported(stderr)).toBe(false)
  expect(reported("cat: note: ENOENT means 'no such file or directory' here")).toBe(false)
})

it('listens once to a socket for every hook that waits on it, and stops with the last', () => {
  const ws = new EventEmitter()
  const lost = [vi.fn(), vi.fn(), vi.fn()]
  const stops = lost.map((one) => onClientLoss(ws as never, one))
  expect([ws.listenerCount('close'), ws.listenerCount('error')]).toEqual([1, 1])
  stops[0]!()
  ws.emit('close')
  expect(lost.map((one) => one.mock.calls.length)).toEqual([0, 1, 1])
  expect([ws.listenerCount('close'), ws.listenerCount('error')]).toEqual([0, 0])

  const again = [vi.fn(), vi.fn()].map((one) => onClientLoss(ws as never, one))
  stops[1]!() // of the loss before: it stops nothing new
  again[0]!()
  expect(ws.listenerCount('close')).toBe(1)
  again[1]!()
  expect([ws.listenerCount('close'), ws.listenerCount('error')]).toEqual([0, 0])
})
