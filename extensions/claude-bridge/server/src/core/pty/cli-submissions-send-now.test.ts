import { afterEach, expect, it, vi } from 'vitest'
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

afterEach(() => {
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

it.each([{ steer: false }, { text: '/help' }, { dialog: true }])(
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
