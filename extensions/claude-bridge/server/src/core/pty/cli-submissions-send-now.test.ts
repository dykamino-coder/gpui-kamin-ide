import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CliSubmissions } from './cli-submissions'
import { inputActivity } from './input-activity'
import type { PtySession } from '../types/pty'

const input = vi.hoisted(() => ({ rawInputDirty: false, activeKind: null, queuedSubmissions: 0 }))
vi.mock('./session-input-coordinator', async (original) => ({
  ...(await original<typeof import('./session-input-coordinator')>()),
  getSessionInputSnapshot: () => input,
}))
vi.mock('./session-io', () => ({ sendToClient: (ws: any, frame: any) => ws.send(frame) }))

function fixture(options: { steer?: boolean; dialog?: boolean; text?: string } = {}) {
  vi.useFakeTimers()
  const frames: any[] = []
  const session = {
    id: 'send-now',
    state: 'running',
    ws: { send: (frame: any) => frames.push(frame) },
  } as unknown as PtySession
  const steer = vi.fn((_text: string, accepted: () => void) => {
    accepted()
    return true
  })
  const submit = vi.fn(() => true)
  const abort = vi.fn(() => true)
  const queue = new CliSubmissions(
    session,
    {
      healthy: () => true,
      holdsWhileBusy: true,
      submit,
      arm: () => false,
      withdrawSubmission: () => false,
      ...(options.steer === false ? {} : { steer }),
    },
    () => true,
    abort,
    () => (options.dialog ? 'dialog:1' : undefined),
  )
  queue.submit('queued', options.text ?? 'Also include the checksum')
  return { queue, frames, steer, submit, abort, session, options }
}

// Send now on request: the old way, with cut-in off (cli-submissions-cut-in.test.ts has the default).
beforeEach(() => vi.stubEnv('CLAUDE_PROXY_DISABLE_SEND_CUT_IN', '1'))
afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllTimers()
  vi.useRealTimers()
})

it('Send now delivers into the running turn through steer exactly once without aborting', () => {
  const f = fixture()
  expect(f.frames.at(-1).actions).toEqual(['cancel', 'push', 'interrupt'])
  f.queue.action('queued', 'push')
  expect(f.steer).toHaveBeenCalledOnce()
  expect(f.steer.mock.calls[0]![0]).toBe('Also include the checksum')
  expect(f.submit).not.toHaveBeenCalled()
  expect(f.abort).not.toHaveBeenCalled()
  expect(f.frames.at(-1)).toMatchObject({ state: 'sending', actions: [] })
  f.queue.action('queued', 'push')
  expect(f.steer).toHaveBeenCalledOnce()
  f.queue.transcript([
    {
      type: 'user',
      uuid: 'native',
      timestamp: new Date().toISOString(),
      message: { role: 'user', content: 'Also include the checksum' },
    } as any,
  ])
  expect(f.frames.at(-1)).toMatchObject({ state: 'read', uuid: 'native', actions: [] })
  f.queue.close()
})

it.each([{ steer: false }, { text: '/compact' }, { dialog: true }])(
  'does not advertise or execute unavailable Send now: %j',
  (options) => {
    const f = fixture(options)
    expect(f.frames.at(-1).actions).toBeDefined()
    expect(f.frames.at(-1).actions).not.toContain('push')
    f.queue.action('queued', 'push')
    expect(f.steer).not.toHaveBeenCalled()
    expect(f.submit).not.toHaveBeenCalled()
    f.queue.close()
  },
)

it('refreshes available actions when an input dialog closes without changing the queued state', () => {
  const f = fixture({ dialog: true })
  expect(f.frames.at(-1).actions).not.toContain('push')
  f.options.dialog = false
  inputActivity(f.session)
  expect(f.frames.at(-1).actions).toContain('push')
  f.queue.close()
})

describe('Send now by default (Claude and Antigravity)', () => {
  beforeEach(() => vi.unstubAllEnvs())

  it('goes into the running turn without a click, exactly once', () => {
    const f = fixture()
    expect(f.steer).toHaveBeenCalledOnce()
    expect(f.abort).not.toHaveBeenCalled()
    expect(f.submit).not.toHaveBeenCalled()
    expect(f.frames.at(-1)).toMatchObject({ state: 'sending', cutIn: true, actions: [] })
    inputActivity(f.session)
    expect(f.queue.action('queued', 'push')).toMatch(/already on its way/)
    expect(f.steer).toHaveBeenCalledOnce()
    f.queue.close()
  })

  it('waits while a dialog holds the input, and goes in the moment it closes', () => {
    const f = fixture({ dialog: true })
    expect(f.steer).not.toHaveBeenCalled()
    expect(f.frames.at(-1)).toMatchObject({ state: 'queued', actions: ['cancel', 'close-dialog'] })
    f.options.dialog = false
    inputActivity(f.session)
    expect(f.steer).toHaveBeenCalledOnce()
    expect(f.frames.at(-1)).toMatchObject({ state: 'sending', cutIn: true })
    f.queue.close()
  })

  it('a terminal command waits for the turn; a Send now click on it is answered, not dropped', () => {
    const f = fixture({ text: '/compact' })
    expect(f.steer).not.toHaveBeenCalled()
    const before = f.frames.length
    expect(f.queue.action('queued', 'push')).toBeUndefined()
    expect(f.frames.length).toBe(before + 1)
    expect(f.frames.at(-1)).toMatchObject({ state: 'queued', actions: ['cancel', 'interrupt'] })
    expect(f.frames.at(-1).warning).toBeTruthy()
    expect(f.queue.action('missing', 'interrupt')).toMatch(/no longer waiting/)
    f.queue.close()
  })
})
