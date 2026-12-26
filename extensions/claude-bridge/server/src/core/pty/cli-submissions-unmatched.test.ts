import { afterEach, expect, it, vi } from 'vitest'
import { CliSubmissions } from './cli-submissions'
import { inputActivity } from './input-activity'
import type { CliModTransport } from './cli-mod-transport'
import type { SubmissionTransport } from './submission-transport'
import type { PtySession } from '../types/pty'

// The read receipt of an accepted message is its prompt row, read by the
// transcript watcher. A loaded host makes turns long and reads late; neither
// may turn a delivered message into "could not be confirmed".
vi.mock('./session-input-coordinator', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./session-input-coordinator')>()),
  getSessionInputSnapshot: () => ({ rawInputDirty: false, activeKind: null, queuedSubmissions: 0 }),
}))
vi.mock('./session-io', () => ({ sendToClient: (ws: any, frame: any) => ws.send(frame) }))

function fixture(transport: Partial<CliModTransport & SubmissionTransport> = {}) {
  vi.useFakeTimers()
  const frames: any[] = []
  let busy = false
  /** Start of the watcher's latest pass that reached the end of the file. */
  let readThrough = 0
  const readSince = vi.fn((since: number) => readThrough >= since)
  const mod = {
    healthy: () => true,
    // The CLI takes the text at its idle prompt.
    submit: vi.fn((_text: string, _fallback: () => void, _id: string, accepted: () => void) => {
      accepted()
      return true
    }),
    ...transport,
  } as unknown as CliModTransport
  const session = {
    id: 's',
    state: 'running',
    ws: { send: (frame: any) => frames.push(frame) },
    jsonlWatcher: { readSince },
  } as unknown as PtySession
  const queue = new CliSubmissions(
    session,
    mod,
    () => busy,
    () => true,
  )
  return {
    queue,
    frames,
    readSince,
    setBusy: (value: boolean) => {
      busy = value
      inputActivity(session)
    },
    passReachedEnd: () => {
      readThrough = Date.now()
      inputActivity(session)
    },
    states: (id: string) => frames.filter((frame) => frame.id === id).map((frame) => frame.state),
  }
}
const prompt = (uuid: string, text: string) =>
  ({ uuid, type: 'user', timestamp: new Date().toISOString(), message: { role: 'user', content: text } }) as any
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

it('waits for the row of a turn longer than the grace period and reads it late', async () => {
  const h = fixture()
  h.queue.submit('r-3', 'third')
  await vi.advanceTimersByTimeAsync(100)
  // The accepted text starts a turn that runs past the grace period.
  h.setBusy(true)
  await vi.advanceTimersByTimeAsync(8_000)
  h.setBusy(false)
  // Idle well past the grace period, but no transcript pass since the idle point.
  await vi.advanceTimersByTimeAsync(6_000)
  expect(h.states('r-3')).not.toContain('uncertain')
  expect(h.readSince).toHaveBeenCalled()
  h.queue.transcript([prompt('row-3', 'third')])
  expect(h.states('r-3').at(-1)).toBe('read')
})

it('reports a missing row only after a pass since the idle point found none', async () => {
  const h = fixture()
  h.queue.submit('lost', 'never stored')
  await vi.advanceTimersByTimeAsync(100)
  h.setBusy(true)
  await vi.advanceTimersByTimeAsync(8_000)
  h.setBusy(false)
  await vi.advanceTimersByTimeAsync(1_000)
  // The grace period counts from the idle point, not from acceptance.
  h.passReachedEnd()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(h.states('lost')).not.toContain('uncertain')
  await vi.advanceTimersByTimeAsync(4_500)
  h.passReachedEnd()
  await vi.advanceTimersByTimeAsync(200)
  expect(h.states('lost').at(-1)).toBe('uncertain')
})

it('closes a message as delivered when its row comes after the warning', async () => {
  const h = fixture()
  h.queue.submit('late', 'stored late')
  await vi.advanceTimersByTimeAsync(5_500)
  h.passReachedEnd()
  await vi.advanceTimersByTimeAsync(200)
  expect(h.states('late').at(-1)).toBe('uncertain')
  h.queue.transcript([prompt('row-late', 'stored late')])
  expect(h.frames.findLast((frame) => frame.id === 'late')).toMatchObject({
    state: 'read',
    uuid: 'row-late',
    warning: undefined,
    actions: [],
  })
})

it('leaves a warning its sender dismissed closed', async () => {
  const h = fixture()
  h.queue.submit('closed', 'stored late')
  await vi.advanceTimersByTimeAsync(5_500)
  h.passReachedEnd()
  await vi.advanceTimersByTimeAsync(200)
  h.queue.action('closed', 'dismiss')
  const before = h.frames.length
  h.queue.transcript([prompt('row-late', 'stored late')])
  expect(h.frames.slice(before)).toEqual([])
})

it('gives a text that still stands in the composer back before the next message wipes it', async () => {
  const order: string[] = []
  const h = fixture({
    takeBack: () => (order.push('taken back'), true),
    submit: ((text: string, _fallback: () => void, _id: string, accepted: () => void) => {
      order.push(text)
      accepted()
      return true
    }) as CliModTransport['submit'],
  })
  h.queue.submit('left', 'left in the composer')
  h.queue.submit('next', 'the next one')
  await vi.advanceTimersByTimeAsync(5_500)
  h.passReachedEnd()
  await vi.advanceTimersByTimeAsync(200)
  expect(h.frames.findLast((frame) => frame.id === 'left')).toMatchObject({ state: 'cancelled', rejected: true })
  expect(h.states('left')).not.toContain('uncertain')
  expect(order).toEqual(['left in the composer', 'taken back', 'the next one'])
})
