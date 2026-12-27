import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { CLI_MOD_VERSION, CliModTransport } from './cli-mod-transport'
import { CliSubmissions } from './cli-submissions'
import { register } from '../../cli-mod/hooks/bridge.js'
import { SubmissionHandoff } from '@kamin/bridge-client/session/handoff'
import {
  clearSessionInputState,
  getSessionInputSnapshot,
  requestMaintenanceSubmission,
  setSessionPromptReady,
} from './session-input-coordinator'
import type { PtySession } from '../types/pty'

const cleanup: Array<() => void> = []
// Send now on request (cut-in off): recovery across replay and an explicit action.
beforeEach(() => {
  vi.stubEnv('CLAUDE_PROXY_DISABLE_SEND_CUT_IN', '1')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
})
afterEach(() => {
  vi.unstubAllEnvs()
  cleanup.splice(0).forEach((dispose) => dispose())
  vi.clearAllTimers()
  vi.useRealTimers()
})

async function fixture(sessionId = 'recovery', busy = true) {
  const transport = new CliModTransport(sessionId)
  cleanup.push(() => transport.dispose())
  // Production uses a Linux UDS; a loopback listener exercises the same HTTP
  // handler on Windows too, without changing the production transport API.
  const server = (transport as unknown as { server: http.Server }).server
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  const poll = (extra: object = {}, route = '/poll') =>
    new Promise<any>((resolve, reject) => {
      const req = http.request({ hostname: '127.0.0.1', port, path: route, method: 'POST' }, (res) => {
        let body = ''
        res.on('data', (data) => {
          body += data
        })
        res.on('end', () => resolve(JSON.parse(body)))
      })
      req.on('error', reject)
      req.end(
        JSON.stringify({
          protocol: 1,
          session: sessionId,
          instance: 'cli',
          version: CLI_MOD_VERSION,
          turnId: 'long-turn',
          ...extra,
        }),
      )
    })
  const writes: string[] = [],
    frames: any[] = []
  let echo: ((data: string) => void) | undefined
  let box = ''
  let reported: Promise<unknown> = Promise.resolve()
  const session = {
    id: sessionId,
    state: 'running',
    detachedAt: null,
    lastActivityAt: new Date(),
    ws: { readyState: 1, bufferedAmount: 0, send: (frame: string) => frames.push(JSON.parse(frame)) },
    pty: {
      // The CLI shows a paste in its composer, and takes it from there at Enter.
      write: (data: string) => {
        writes.push(data)
        const text = box
        box = data.startsWith('\x1b[200~') ? data.slice(6, -6) : ''
        if (data === '\r')
          void hooks.get('prompt.submit')!(engine, { text, origin: { kind: 'composer' } }, async () => ({}))
        else if (box) hooks.get('prompt.change')!(engine, { text: box, origin: { kind: 'engine' } }, () => {})
      },
      onData: (cb: (data: string) => void) => {
        echo = cb
        return {
          dispose() {
            echo = undefined
          },
        }
      },
    },
  } as unknown as PtySession
  // Recovery tests start during an existing turn, after the first real prompt.
  setSessionPromptReady(session, true)
  setSessionPromptReady(session, false)
  cleanup.push(() => clearSessionInputState(session))
  const queue = new CliSubmissions(
    session,
    transport,
    () => busy,
    () => true,
  )
  const hooks = new Map<string, (...args: any[]) => any>()
  register((event: string, hook: (...args: any[]) => any) => hooks.set(event, hook))
  let tick: () => Promise<void> = async () => {}
  let loss: { where: 'request' | 'response'; acks?: boolean } | undefined
  const steered: string[] = []
  const engine = {
    prompt: {
      fill: async () => ({ isFilled: true }),
      read: async () => ({ text: box, cursor: 0 }),
      // A steer goes in through the CLI's own prompt submit (cli-mod input-delivery.js).
      submit: async ({ text }: { text: string }) => {
        steered.push(text)
        return {}
      },
    },
    env: { get: async () => sessionId },
    session: { version: async () => ({ version: CLI_MOD_VERSION }) },
    clock: {
      now: async () => 0,
      every: (_: number, cb: () => Promise<void>) => {
        tick = cb
      },
    },
    http: {
      fetch: async (url: string, options: { body: string }) => {
        const now = loss && (!loss.acks || JSON.parse(options.body).acks.length > 0)
        const lose = now ? loss!.where : undefined
        if (now) loss = undefined
        if (lose === 'request') throw new Error('lost request')
        const answer = poll({ ...JSON.parse(options.body), instance: 'cli' }, new URL(url).pathname)
        reported = answer
        const response = await answer
        if (lose === 'response') throw new Error('lost response')
        return { ok: true, text: JSON.stringify(response) }
      },
    },
  }
  await hooks.get('session.start')!(engine, { isInteractive: true, surface: 'terminal' }, async () => ({}))
  return {
    queue,
    transport,
    poll,
    writes,
    steered,
    frames,
    session,
    tick: () => tick(),
    /** One exchange fails: the next, or with `acks` the one that answers a command. */
    lose: (where: 'request' | 'response', acks = false) => {
      loss = { where, acks }
    },
    finish: async () => {
      vi.advanceTimersByTime(50)
      echo?.('echo')
      // The module's word that the text stands in the composer.
      await new Promise((resolve) => setImmediate(resolve))
      await reported
      vi.advanceTimersByTime(160)
    },
  }
}

describe('submission delivery recovery through the real PTY coordinator', () => {
  it('routes by current user input and associates negative acknowledgements with their submission ID', async () => {
    const f = await fixture('routing-and-id', false)
    await f.poll({ turnId: null })
    const send = vi.fn(),
      uncertain = vi.fn()
    f.transport.terminalDelivery = { needs: (text) => text.includes('@'), send }
    f.transport.onUncertain = uncertain
    f.transport.submit('history @file\ncontinue', vi.fn(), 'first', vi.fn(), vi.fn(), 'continue')
    const { commands } = await f.poll({ turnId: null })
    expect(commands).toEqual([
      { id: 1, kind: 'arm', text: 'history @file\ncontinue', exact: 'history @file\ncontinue', submissionId: 'first' },
    ])
    await f.poll({ turnId: null, acks: [{ id: 1, rejected: true }] })
    expect(uncertain).toHaveBeenCalledExactlyOnceWith('first', true)
    expect(send).not.toHaveBeenCalled()
  })

  it('cannot inject Escape from an unsolicited close event', async () => {
    const f = await fixture('no-automatic-close', false)
    await f.poll({ turnId: null })
    const accepted = vi.fn()
    f.transport.submit('question', vi.fn(), 'question-id', accepted)
    await f.poll({ turnId: null })
    await f.poll({
      turnId: null,
      inputEvents: [
        { id: 1, state: 'close' },
        { id: 999, state: 'close' },
      ],
    })
    expect(f.writes).toEqual([])
    expect(accepted).not.toHaveBeenCalled()
    await f.poll({ turnId: null, acks: [{ id: 1 }] })
    expect(accepted).toHaveBeenCalledOnce()
    expect(f.writes).toEqual([])
  })

  it('ignores stale readiness across concurrent poll reports', async () => {
    const f = await fixture('ordered-input-state', false)
    const input = vi.fn()
    f.transport.onInputState = input
    await f.poll({ turnId: null, inputObservations: [{ sequence: 2, state: 'dialog' }] })
    f.transport.submit('question', vi.fn(), 'question-id')
    await f.poll({ turnId: null })
    await f.poll({
      turnId: null,
      inputObservations: [{ sequence: 1, state: 'ready' }],
      inputEvents: [{ id: 1, state: 'ready', sequence: 1 }],
    })
    expect(input).toHaveBeenCalledExactlyOnceWith('dialog')
    await f.poll({ turnId: null, inputObservations: [{ sequence: 3, state: 'ready' }] })
    expect(input.mock.calls).toEqual([['dialog'], ['ready']])
  })

  it('keeps a freshly confirmed user wait but bounds a missing readiness signal', async () => {
    vi.useFakeTimers()
    const f = await fixture('wait-progress', false)
    await f.poll({ turnId: null })
    const uncertain = vi.fn()
    f.transport.onUncertain = uncertain
    f.transport.submit('question', vi.fn(), 'question-id')
    await f.poll({ turnId: null })
    for (let elapsed = 0; elapsed < 200_000; elapsed += 1000) {
      vi.advanceTimersByTime(1000)
      await f.poll({ turnId: null, inputEvents: [{ id: 1, state: 'waiting' }] })
    }
    expect(uncertain).not.toHaveBeenCalled()
    for (let elapsed = 0; elapsed < 31_000; elapsed += 1000) {
      vi.advanceTimersByTime(1000)
      await f.poll({ turnId: null })
    }
    expect(uncertain).toHaveBeenCalledOnce()
  })

  it('bounds a claimed submit without an ack while real HTTP heartbeats keep arriving', async () => {
    vi.useFakeTimers()
    const f = await fixture('claimed-without-turn', false)
    f.queue.submit('unconfirmed', 'a question whose turn never starts')
    f.queue.submit('next', 'the following question')
    expect((await f.poll({ turnId: null })).commands).toEqual([
      { id: 1, kind: 'submit', text: 'a question whose turn never starts', submissionId: 'unconfirmed' },
    ])
    for (let elapsed = 0; elapsed < 187_000; elapsed += 1000) {
      vi.advanceTimersByTime(1000)
      await f.poll({ turnId: null })
    }
    expect(f.transport.healthy()).toBe(true)
    expect(f.frames.filter((frame) => frame.id === 'unconfirmed' && frame.state === 'uncertain')).toHaveLength(1)
    expect(f.writes).toEqual([]) // A possibly queued prompt must not be typed again.
  })

  it('rebinds during a lost arm ack and delivers both pending items exactly once in the new CLI', async () => {
    const old = await fixture('old'),
      next = await fixture('new')
    const rows: any[] = []
    const outbox = new SubmissionHandoff((update) => rows.push(update))
    for (const [id, text] of [
      ['one', 'first'],
      ['two', 'second'],
    ]) {
      outbox.remember(id!, text!)
      old.queue.submit(id!, text!)
    }
    old.lose('request', true)
    await old.tick() // CLI claimed the arm; its acknowledgement has not arrived.
    old.frames.forEach((frame) => outbox.receive(frame))
    const safe = old.queue.handoff()
    expect(safe).toEqual(['one', 'two'])
    outbox.end(safe, true)
    await old.tick() // A late acknowledgement cannot write into the retired PTY.
    await old.finish()
    expect(old.writes).toEqual([])
    outbox.resume((text, id) => next.queue.submit(id, text))
    outbox.resume(() => {
      throw new Error('duplicate handoff')
    })
    for (let i = 0; i < 2; i++) {
      await next.tick()
      await next.tick()
      await next.finish()
      vi.advanceTimersByTime(100)
    }
    for (const id of safe) {
      next.queue.action(id, 'push')
      next.queue.submit(id, 'duplicate frame')
    }
    await next.finish()
    expect(next.writes).toEqual(['\x15', '\x1b[200~first\x1b[201~', '\r', '\x15', '\x1b[200~second\x1b[201~', '\r'])
    expect(rows.every((row) => row.state === 'queued')).toBe(true)
  })

  it('never transfers native or claimed-submit outcomes automatically', async () => {
    const f = await fixture()
    f.queue.submit('native', 'already handed off')
    await f.tick()
    await f.tick()
    expect(f.queue.handoff()).toEqual([])
    const idle = await fixture('idle')
    idle.transport.submit('not polled', () => {}, 'unclaimed')
    expect(idle.transport.withdrawSubmission('unclaimed')).toBe(true)
    idle.transport.submit('claimed', () => {}, 'claimed')
    await idle.poll()
    expect(idle.transport.withdrawSubmission('claimed')).toBe(false)
  })
  it('delivers during a long turn while maintenance is waiting for idle', async () => {
    const f = await fixture()
    requestMaintenanceSubmission(f.session, 'reload-skills', '/reload-skills')
    f.queue.submit('message', 'continue this turn')
    const { commands } = await f.poll()
    expect(commands).toEqual([{ id: 1, kind: 'arm', submissionId: 'message', text: 'continue this turn' }])
    await f.poll({ acks: [{ id: 1 }] })
    await f.finish()
    await f.poll({ acks: [{ stood: 'message' }] })
    expect(f.writes).toEqual(['\x15', '\x1b[200~continue this turn\x1b[201~', '\r'])
    expect(getSessionInputSnapshot(f.session)).toMatchObject({
      promptReady: false,
      pendingMaintenance: ['reload-skills'],
    })
  })

  it.each(['arm-response', 'ack-request', 'ack-response'] as const)(
    'recovers a lost %s and delivers once across replay and Send now',
    async (where) => {
      const f = await fixture()
      f.queue.submit('message', 'once')
      if (where === 'arm-response') {
        f.lose('response')
        await f.tick()
        expect(f.writes).toEqual([])
      } else f.lose(where === 'ack-request' ? 'request' : 'response', true)
      await f.tick() // The server retries a lost arm with its original identity.
      if (where !== 'ack-response') expect(f.writes).toEqual(where === 'ack-request' ? [] : ['\x15'])
      f.queue.action('message', 'push')
      f.frames.length = 0
      const reconnected: any[] = []
      f.session.ws = {
        readyState: 1,
        bufferedAmount: 0,
        send: (frame: string) => reconnected.push(JSON.parse(frame)),
      } as unknown as PtySession['ws']
      f.queue.replay() // A newly attached client sees the authoritative receipt.
      expect(reconnected.at(-1)).toMatchObject({
        id: 'message',
        state: 'sending',
      })
      await f.tick() // Restored acknowledgements must not invoke the handoff twice.
      f.queue.replay()
      expect(reconnected.at(-1)).toMatchObject({ id: 'message', state: 'sending' })
      f.queue.submit('message', 'once')
      f.queue.action('message', 'push')
      await f.finish()
      f.queue.replay()
      expect(reconnected.at(-1)).toMatchObject({ id: 'message', state: 'native' })
      vi.advanceTimersByTime(1000)
      expect(f.writes).toEqual(['\x15', '\x1b[200~once\x1b[201~', '\r'])
      expect((await f.poll()).commands).toEqual([])
    },
  )
})

describe('Send now by default through the real mod transport', () => {
  it.each(['ack-request', 'ack-response'] as const)(
    'a message sent during a turn goes into it without a click, once, across a lost %s and a reconnect',
    async (where) => {
      vi.unstubAllEnvs()
      const f = await fixture()
      f.queue.submit('message', 'once')
      expect(f.frames.filter((r) => r.id === 'message').at(-1)).toMatchObject({ state: 'sending', cutIn: true })
      f.lose(where === 'ack-request' ? 'request' : 'response', true)
      await f.tick()
      const reconnected: any[] = []
      f.session.ws = {
        readyState: 1,
        bufferedAmount: 0,
        send: (frame: string) => reconnected.push(JSON.parse(frame)),
      } as unknown as PtySession['ws']
      f.queue.replay() // A newly attached view sees the same delivery.
      expect(reconnected.at(-1)).toMatchObject({ id: 'message', state: 'sending', cutIn: true })
      await f.tick() // Restored acknowledgements must not deliver twice.
      f.queue.submit('message', 'once') // The page resends it after the reconnect.
      expect(f.queue.action('message', 'push')).toMatch(/already on its way/)
      for (let i = 0; i < 3; i++) await f.tick()
      vi.advanceTimersByTime(1000)
      expect(f.steered).toEqual(['once'])
      expect(f.writes).toEqual([])
      expect((await f.poll()).commands).toEqual([])
    },
  )
})
