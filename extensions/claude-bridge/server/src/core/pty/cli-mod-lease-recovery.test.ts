import { afterEach, expect, it, vi } from 'vitest'
import { Readable } from 'node:stream'
import { CLI_MOD_VERSION, CliModTransport } from './cli-mod-transport'
import { createState, registerTransport } from '../../cli-mod/hooks/transport.js'
import { SessionCliControl } from './session-cli-control'
import type { PtySession } from '../types/pty'

vi.mock('./session-io', () => ({
  sendToClient: (ws: { send(frame: unknown): void }, frame: unknown) => ws.send(frame),
}))
vi.mock('./session-input-coordinator', async (original) => ({
  ...(await original<typeof import('./session-input-coordinator')>()),
  getSessionInputSnapshot: () => ({
    rawInputDirty: false,
    activeKind: null,
    queuedSubmissions: 0,
    pendingMaintenance: [],
  }),
}))

const transports: CliModTransport[] = []
const controls: SessionCliControl[] = []
afterEach(() => {
  controls.splice(0).forEach((control) => control.close())
  transports.splice(0).forEach((transport) => transport.dispose())
  vi.restoreAllMocks()
})

async function fixture(client = false) {
  let now = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  const transport = new CliModTransport('session-a')
  transports.push(transport)
  const frames: Array<{ type: string; id?: string; state?: string; uuid?: string }> = []
  const control = client
    ? new SessionCliControl(
        {
          id: 'session-a',
          state: 'running',
          ws: { send: (frame: (typeof frames)[number]) => frames.push(frame) },
          pty: { write: vi.fn() },
        } as unknown as PtySession,
        transport,
      )
    : undefined
  if (control) controls.push(control)
  const requests: string[] = []
  let loseCommands = false
  const fetch = vi.fn(async (url: string, options: { body: string }) => {
    const route = new URL(url).pathname
    requests.push(route)
    return new Promise<{ ok: boolean; status: number; text: string }>((resolve, reject) => {
      const req = Object.assign(Readable.from([Buffer.from(options.body)]), { method: 'POST', url: route })
      let status = 0
      const res = {
        writableEnded: false,
        once: () => res,
        on: () => res,
        writeHead(code: number) {
          status = code
          return res
        },
        end(text = '') {
          res.writableEnded = true
          if (loseCommands && JSON.parse(text || '{}').commands?.length) {
            loseCommands = false
            reject(new Error('CLI paused before receiving the poll response'))
            return res
          }
          resolve({ ok: status === 200, status, text })
          return res
        },
      }
      ;(transport as unknown as { server: import('node:http').Server }).server.emit('request', req, res)
    })
  })
  let tick: () => Promise<void>
  let dialog = false
  const submit = vi.fn(async () => ({}))
  type Hook = (engine: unknown, event: unknown, next: () => void) => unknown
  const hooks = new Map<string, Hook>()
  const state = createState()
  registerTransport((name: string, hook: Hook) => hooks.set(name, hook), state)
  const engine = {
    http: { fetch },
    env: { get: async (key: string) => (key === 'BRIDGE_CLI_MOD_SESSION' ? 'session-a' : 'socket') },
    session: { version: async () => ({ version: CLI_MOD_VERSION }) },
    clock: {
      now: async () => now,
      every: (_ms: number, callback: typeof tick) => {
        tick = callback
      },
    },
    prompt: { fill: async () => (dialog ? { isFilled: false, refusal: 'dialog' } : { isFilled: true }), submit },
  }
  await hooks.get('session.start')!(engine, { isInteractive: true, surface: 'terminal' }, () => {})
  return {
    transport,
    submit,
    requests,
    state,
    control,
    frames,
    loseCommands: () => {
      loseCommands = true
    },
    tick: () => tick(),
    dialog: (value: boolean) => {
      dialog = value
    },
    expire: () => {
      now += 4000
      expect(transport.healthy()).toBe(false)
    },
  }
}

it('registers again after a four-second lease gap and delivers the next message once', async () => {
  const f = await fixture()
  f.expire()
  let waiting = true
  f.transport.onTurn = () => {
    if (waiting) waiting = !f.transport.submit('after gap', vi.fn(), 'next')
  }
  await f.tick()
  expect(f.transport.healthy()).toBe(true)
  await f.tick()
  await f.tick()
  expect(f.requests.filter((route) => route === '/hello')).toHaveLength(2)
  expect(f.submit.mock.calls).toEqual([[{ text: 'after gap', asUser: true }]])
})

it('recovers while a claimed prompt waits for a dialog without replaying it', async () => {
  const f = await fixture()
  f.dialog(true)
  const fallback = vi.fn()
  const accepted = vi.fn()
  const uncertain = vi.fn()
  f.transport.onUncertain = uncertain
  expect(f.transport.submit('held across gap', fallback, 'held', accepted)).toBe(true)
  await f.tick()
  expect(f.submit).not.toHaveBeenCalled()
  expect(f.state.inputDelivery.jobs.size).toBe(1)
  f.expire()
  await f.tick()
  expect(f.transport.healthy()).toBe(true)
  f.dialog(false)
  await f.tick()
  await f.tick()
  await f.tick()
  expect(f.submit.mock.calls).toEqual([[{ text: 'held across gap', asUser: true }]])
  expect(fallback).not.toHaveBeenCalled()
  expect(uncertain).not.toHaveBeenCalled()
  expect(accepted).toHaveBeenCalledOnce()
  expect(f.state.inputDelivery.jobs.size).toBe(0)
})

it.each([false, true])('recovers a paused CLI with lost poll response=%s and confirms exactly once', async (lost) => {
  const f = await fixture()
  const accepted = vi.fn()
  const fallback = vi.fn()
  const uncertain = vi.fn()
  f.transport.onUncertain = uncertain
  if (lost) f.loseCommands()
  expect(f.transport.submit('sent during pause', fallback, 'paused', accepted)).toBe(true)
  await f.tick()
  // Either no command reached the CLI, or it submitted but its ACK is still local.
  expect(f.submit).toHaveBeenCalledTimes(lost ? 0 : 1)
  f.expire()
  for (let n = 0; n < 4; n++) await f.tick()
  expect(f.submit.mock.calls).toEqual([[{ text: 'sent during pause', asUser: true }]])
  expect(accepted).toHaveBeenCalledOnce()
  expect(uncertain).not.toHaveBeenCalled()
  expect(fallback).not.toHaveBeenCalled()
})

it.each([false, true])('keeps the client receipt recoverable across a lease gap, lost poll=%s', async (lost) => {
  const f = await fixture(true)
  if (lost) f.loseCommands()
  expect(f.control!.submit('client message during pause', 'client-paused')).toBe(true)
  await new Promise((resolve) => setTimeout(resolve, 100))
  await f.tick()
  f.expire()
  for (let n = 0; n < 4; n++) await f.tick()
  f.control!.transcript([
    {
      uuid: 'native-row',
      timestamp: new Date(Date.now()).toISOString(),
      type: 'user',
      message: { role: 'user', content: 'client message during pause' },
    },
  ])
  expect(f.submit).toHaveBeenCalledOnce()
  const receipts = f.frames.filter((frame) => frame.type === 'session:submission' && frame.id === 'client-paused')
  expect(receipts.some((frame) => frame.state === 'uncertain')).toBe(false)
  expect(receipts.at(-1)).toMatchObject({ state: 'read', uuid: 'native-row' })
})
