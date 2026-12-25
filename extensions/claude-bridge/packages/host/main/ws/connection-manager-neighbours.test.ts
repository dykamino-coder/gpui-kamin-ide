import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))
const fixture = vi.hoisted(() => ({ home: '' }))
vi.mock('os', async original => {
  const actual = await original<typeof import('node:os')>()
  return { ...actual, default: { ...actual, homedir: () => fixture.home || actual.homedir() } }
})
import fs from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { Socket } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { WebSocketServer, type WebSocket } from 'ws'
import { runGit } from '../lib/git-async'
import { registerMarketplaceIPC } from '../ipc/marketplaces'
import { ConnectionManager } from './kaminide-tab'

// What goes wrong beside a chat must not reach it: another tab whose session
// cannot start (INC-2026-0028) and a marketplace whose server never answers
// (INC-2026-0048). Real sockets and real Git; only the clock is moved.

let http: Server
let wss: WebSocketServer
let port = 0
/** What the server answers to a start of the tab in this folder: an error, or a session. */
const refusals = new Map<string, object>()
const starts: string[] = []
const submitted: string[] = []
const stalled = new Set<Socket>()
beforeEach(async () => {
  refusals.clear()
  starts.length = submitted.length = 0
  http = createServer((req, res) => {
    // A marketplace server that takes the connection and stays silent.
    if (req.url?.startsWith('/market')) return void stalled.add(req.socket)
    req.resume()
    res.end('{"ok":true}')
  })
  wss = new WebSocketServer({ server: http })
  wss.on('connection', (socket: WebSocket) => {
    const send = (frame: object) => socket.send(JSON.stringify(frame))
    let sessionId = ''
    socket.on('message', raw => {
      const frame = JSON.parse(String(raw))
      if (frame.type === 'session:create' || frame.type === 'session:resume') {
        starts.push(frame.cwd)
        sessionId = `s-${frame.cwd}`
        const refusal = refusals.get(frame.cwd)
        if (!refusal) return send({ type: 'session:created', sessionId, engine: 'claude' })
        send({ type: 'session:error', fatal: true, ...refusal })
        socket.close(1011)
      } else if (frame.type === 'session:submitText') {
        submitted.push(frame.data)
        send({ type: 'session:submission', sessionId, id: frame.submissionId, text: frame.data, state: 'read' })
      }
    })
  })
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve))
  port = (http.address() as { port: number }).port
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'Date'] })
})
const managers: ConnectionManager[] = []
afterEach(async () => {
  vi.useRealTimers()
  for (const m of managers.splice(0)) m.dispose()
  for (const socket of [...stalled]) socket.destroy()
  stalled.clear()
  for (const socket of wss.clients) socket.terminate()
  await new Promise(resolve => wss.close(resolve))
  await new Promise(resolve => http.close(resolve))
})

function tab(cwd: string): ConnectionManager {
  const window = { isDestroyed: () => false, webContents: { send: vi.fn() } }
  const m = new ConnectionManager(
    { serverUrl: `ws://127.0.0.1:${port}`, token: 'synthetic', engine: 'claude', cwd } as any, window as any, `tab-${cwd}`)
  managers.push(m)
  m.connect()
  return m
}
const status = (m: ConnectionManager) => m.getExtendedState().status
const ready = (m: ConnectionManager) => vi.waitFor(() => expect(status(m)).toBe('authenticated'), 15_000)
async function works(m: ConnectionManager, text: string) {
  expect(m.submitText(text, `id-${text}`)).toBe(true)
  await vi.waitFor(() => expect(submitted).toContain(text), 10_000)
  expect(status(m)).toBe('authenticated')
}
const startsOf = (cwd: string) => starts.filter(at => at === cwd).length

describe('a tab whose session cannot start (INC-2026-0028)', () => {
  it('retries at growing intervals, leaves the other tab alone and stops when it is closed', async () => {
    refusals.set('/broken', { error: 'Synthetic engine did not start' })
    const healthy = tab('/healthy')
    await ready(healthy)
    const broken = tab('/broken')
    await vi.waitFor(() => expect(startsOf('/broken')).toBe(1), 10_000)
    const perMinute: number[] = []
    for (let minute = 0; minute < 3; minute++) {
      const before = startsOf('/broken')
      for (let s = 0; s < 60; s++) await vi.advanceTimersByTimeAsync(1_000)
      perMinute.push(startsOf('/broken') - before)
      await works(healthy, `minute ${minute}`)
    }
    // Backoff up to 30 s: no loop, and it never gives the chat up by itself.
    expect(perMinute[0]).toBeLessThanOrEqual(8)
    expect(perMinute[2]).toBeGreaterThanOrEqual(1)
    expect(perMinute[2]).toBeLessThanOrEqual(3)

    broken.disconnect({ endSession: true })
    const closed = startsOf('/broken')
    for (let s = 0; s < 120; s++) await vi.advanceTimersByTimeAsync(1_000)
    expect(startsOf('/broken')).toBe(closed)
    expect(startsOf('/healthy')).toBe(1)
    await works(healthy, 'after the close')
  }, 60_000)

  it('does not try again by itself when the server says it would repeat', async () => {
    refusals.set('/broken', { error: 'Synthetic engine is not signed in', retry: false })
    const healthy = tab('/healthy')
    const broken = tab('/broken')
    await ready(healthy)
    await vi.waitFor(() => expect(status(broken)).toBe('error'), 10_000)
    for (let s = 0; s < 120; s++) await vi.advanceTimersByTimeAsync(1_000)
    expect(startsOf('/broken')).toBe(1)
    expect(broken.getExtendedState().error).toBe('Synthetic engine is not signed in')
    await works(healthy, 'still here')
  }, 60_000)
})

it('a chat starts and answers while the start-up marketplace update hangs, and after it fails (INC-2026-0048)', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inc-0048-'))
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    fixture.home = root
    const checkout = path.join(root, 'market')
    fs.mkdirSync(checkout)
    await runGit(['init', '--initial-branch=main'], { cwd: checkout })
    await runGit(['remote', 'add', 'origin', `http://127.0.0.1:${port}/market`], { cwd: checkout })
    await runGit(['config', 'branch.main.remote', 'origin'], { cwd: checkout })
    await runGit(['config', 'branch.main.merge', 'refs/heads/main'], { cwd: checkout })
    const plugins = path.join(root, '.kbridge', 'plugins')
    fs.mkdirSync(plugins, { recursive: true })
    fs.writeFileSync(path.join(plugins, 'known_marketplaces.json'),
      JSON.stringify({ slow: { source: { source: 'git' }, installLocation: checkout } }))

    const stop = registerMarketplaceIPC(() => null, async () => {})
    await vi.advanceTimersByTimeAsync(8_000)
    await vi.waitFor(() => expect(stalled.size).toBe(1), 20_000)
    const during = tab('/during')
    await ready(during)
    await works(during, 'while the update hangs')
    expect(warned.mock.calls.flat().join()).not.toContain('auto-refresh failed')

    for (const socket of stalled) socket.destroy()
    await vi.waitFor(() => expect(warned.mock.calls.flat().join()).toContain('auto-refresh failed for "slow"'), 20_000)
    await works(during, 'after the update failed')
    await ready(tab('/after'))
    stop()
  } finally {
    fixture.home = ''
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  }
}, 60_000)