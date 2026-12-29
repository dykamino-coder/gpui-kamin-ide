// Escape takes back what no engine has taken yet: every message Bridge still
// holds comes back to its sender once, and none of them is sent afterwards.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CliSubmissions, type SubmissionTransport } from './cli-submissions'
import type { PtySession } from '../types/pty'

vi.mock('./session-input-coordinator', () => ({
  getSessionInputSnapshot: () => ({ rawInputDirty: false, activeKind: null, queuedSubmissions: 0 }),
  isTerminalResponseInput: () => false,
  sessionInputPanelOpen: () => false,
  sessionInputAllowed: () => true,
  submitCoordinatedText: vi.fn(),
}))
vi.mock('./session-io', () => ({ sendToClient: (ws: any, frame: any) => ws.send(frame) }))

function fixture(engine: string, busy: { value: boolean }) {
  vi.useFakeTimers()
  const frames: any[] = []
  const session = {
    id: `${engine}-session`,
    engine,
    state: 'running',
    ws: { send: (frame: any) => frames.push(frame) },
  } as unknown as PtySession
  const mod: SubmissionTransport = {
    healthy: () => true,
    submit: vi.fn(() => true),
    arm: vi.fn(() => true),
    withdrawSubmission: vi.fn(() => false),
    holdsWhileBusy: true,
  }
  const queue = new CliSubmissions(
    session,
    mod,
    () => busy.value,
    () => true,
  )
  const last = (id: string) => frames.filter((frame) => frame.id === id).at(-1)
  return { queue, mod, frames, last }
}

afterEach(() => vi.useRealTimers())

describe.each(['claude', 'antigravity'])('%s: Escape returns the held queue', (engine) => {
  it('returns every queued message once, in order, and sends none of them when the turn ends', () => {
    const busy = { value: true }
    const f = fixture(engine, busy)
    f.queue.submit('first', 'one')
    f.queue.submit('second', 'two')
    expect(f.last('first').state).toBe('queued')

    expect(f.queue.returnQueued()).toEqual(['first', 'second'])
    for (const id of ['first', 'second'])
      expect(f.last(id)).toMatchObject({ state: 'cancelled', rejected: true, cancelable: false })
    const count = f.frames.length
    expect(f.queue.returnQueued()).toEqual([])
    expect(f.frames).toHaveLength(count)

    busy.value = false
    vi.advanceTimersByTime(500)
    expect(f.mod.submit).not.toHaveBeenCalled()
    f.queue.close()
  })

  it('says of a message the person took back that they did, and of no other', () => {
    const f = fixture(engine, { value: true })
    for (const id of ['escaped', 'cancelled', 'stopped']) {
      f.queue.submit(id, id)
      if (id === 'cancelled') f.queue.action(id, 'cancel')
      else f.queue.returnQueued(id === 'stopped' ? 'Stopped before sending.' : undefined)
      expect(f.last(id)).toMatchObject({ state: 'cancelled', rejected: true })
      expect(f.last(id).takenBack).toBe(id === 'stopped' ? undefined : true)
    }
    f.queue.close()
  })

  it('leaves a message the CLI already took with the CLI', () => {
    const busy = { value: false }
    const f = fixture(engine, busy)
    f.queue.submit('taken', 'already handed over')
    expect(f.last('taken').state).toBe('sending')
    busy.value = true
    f.queue.submit('held', 'still ours')
    expect(f.queue.returnQueued()).toEqual(['held'])
    expect(f.last('taken').state).toBe('sending')
    expect(f.last('taken').rejected).toBeUndefined()
    f.queue.close()
  })
})
