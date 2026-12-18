import { afterEach, expect, it, vi } from 'vitest'
import { Readable } from 'node:stream'
import { CLI_MOD_VERSION, CliModTransport } from './cli-mod-transport'
import { createState, registerTransport } from '../../cli-mod/hooks/transport.js'

const transports: CliModTransport[] = []
afterEach(() => {
  transports.splice(0).forEach((transport) => transport.dispose())
  vi.restoreAllMocks()
})

async function fixture() {
  let now = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  const transport = new CliModTransport('session-a')
  transports.push(transport)
  const requests: string[] = []
  const fetch = vi.fn(async (url: string, options: { body: string }) => {
    const route = new URL(url).pathname
    requests.push(route)
    return new Promise<{ ok: boolean; status: number; text: string }>((resolve) => {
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
  type Hook = (...args: any[]) => unknown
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
  expect(f.transport.submit('held across gap', fallback, 'held')).toBe(true)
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
  expect(f.state.inputDelivery.jobs.size).toBe(0)
})
