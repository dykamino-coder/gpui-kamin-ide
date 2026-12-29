import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CodexHeldSubmissions } from './codex-held-submissions'
import { INTERRUPTING } from './submission-cut-in'
import { ABORT_GRACE_MS, KEY_SETTLE_MS, NOT_INTERRUPTED } from './turn-interrupt'
import type { PtySession } from '../types/pty'

vi.mock('./session-io', () => ({ sendToClient: (ws: any, frame: any) => ws.send(frame) }))

function fixture() {
  const frames: any[] = []
  const session = {
    id: 'codex',
    engine: 'codex',
    ws: { send: (frame: any) => frames.push(frame) },
    pendingElicitations: new Map(),
  } as unknown as PtySession
  let busy = true
  let available = true
  const deliver = vi.fn()
  const abort = vi.fn()
  const queue = new CodexHeldSubmissions(
    session,
    () => busy,
    deliver,
    () => available,
    abort,
  )
  const item = (id: string, text = id) => ({ id, text, userText: text, createdAt: Date.now() })
  return {
    queue,
    frames,
    deliver,
    abort,
    item,
    session,
    idle: () => {
      busy = false
    },
    block: () => {
      available = false
    },
    unblock: () => {
      available = true
    },
  }
}

// Send now on request (cut-in off); the default is in the describe below.
beforeEach(() => vi.stubEnv('CLAUDE_PROXY_DISABLE_SEND_CUT_IN', '1'))
afterEach(() => vi.unstubAllEnvs())

it('advertises Send now and pushes once into the running turn without interrupting', () => {
  const f = fixture()
  f.queue.hold(f.item('clarification'))
  expect(f.frames.at(-1).actions).toEqual(['cancel', 'push', 'interrupt'])
  f.queue.push('clarification')
  f.queue.push('clarification')
  expect(f.deliver).toHaveBeenCalledOnce()
  expect(f.abort).not.toHaveBeenCalled()
  expect(f.queue.size).toBe(0)
})

it.each(['slash', 'card', 'transport'])('does not advertise or execute unavailable steering: %s', (kind) => {
  const f = fixture()
  if (kind === 'card') f.session.pendingElicitations.set('request', {} as any)
  if (kind === 'transport') f.block()
  f.queue.hold(f.item('held', kind === 'slash' ? '/help' : 'clarification'))
  expect(f.frames.at(-1).actions).not.toContain('push')
  f.queue.push('held')
  expect(f.deliver).not.toHaveBeenCalled()
})

it('says of a message the person took back that they did, and of no other', () => {
  const f = fixture()
  for (const id of ['escaped', 'cancelled', 'ended']) {
    f.queue.hold(f.item(id))
    if (id === 'cancelled') f.queue.cancel(id)
    else f.queue.returnAll(id === 'ended' ? 'The session ended.' : undefined)
    expect(f.frames.at(-1)).toMatchObject({ id, state: 'cancelled', rejected: true })
    expect(f.frames.at(-1).takenBack).toBe(id === 'ended' ? undefined : true)
  }
})
it('Interrupt and send waits for the interrupted turn to end and prioritizes the addressed message', () => {
  const f = fixture()
  f.queue.hold(f.item('first'))
  f.queue.hold(f.item('second'))
  f.queue.interrupt('second')
  expect(f.abort).toHaveBeenCalledOnce()
  expect(f.deliver).not.toHaveBeenCalled()
  f.idle()
  f.queue.next()
  expect(f.deliver.mock.calls[0]![0].id).toBe('second')
})

it('says at once that it is interrupting, and keeps saying so until the turn ends', () => {
  const f = fixture()
  f.queue.hold(f.item('held'))
  f.queue.interrupt('held')
  expect(f.frames.at(-1)).toMatchObject({ id: 'held', state: 'queued', warning: INTERRUPTING })
  f.queue.refresh()
  expect(f.frames.at(-1)).toMatchObject({ id: 'held', state: 'queued', warning: INTERRUPTING })
})

it.each([
  ['no turn to end yet', 'ChatGPT has not started the turn yet'],
  ['codex refused', 'turn/interrupt failed'],
])('answers an interrupt that could not end the turn (%s) and keeps the message waiting', async (_case, why) => {
  const f = fixture()
  f.abort.mockResolvedValue(why)
  f.queue.hold(f.item('held'))
  f.queue.interrupt('held')
  await vi.waitFor(() => expect(f.frames.at(-1).warning).toContain(why))
  expect(f.frames.at(-1)).toMatchObject({ id: 'held', state: 'queued', actions: ['cancel', 'push', 'interrupt'] })
  expect(f.frames.at(-1).warning).toMatch(/^Interrupt and send cannot run right now: /)
  f.idle()
  f.queue.next()
  expect(f.deliver.mock.calls[0]![0].id).toBe('held')
})

describe('Send now by default', () => {
  beforeEach(() => vi.unstubAllEnvs())

  it('goes into the running turn without a click, exactly once', () => {
    const f = fixture()
    f.queue.hold(f.item('clarification'))
    expect(f.deliver).toHaveBeenCalledOnce()
    expect(f.frames.at(-1)).toMatchObject({ id: 'clarification', state: 'sending', cutIn: true, actions: [] })
    f.queue.refresh()
    f.queue.next()
    f.queue.push('clarification')
    expect(f.deliver).toHaveBeenCalledOnce()
  })

  it('waits while codex cannot take it, and goes in the moment it can', () => {
    const f = fixture()
    f.block()
    f.queue.hold(f.item('held'))
    expect(f.deliver).not.toHaveBeenCalled()
    expect(f.frames.at(-1)).toMatchObject({ state: 'queued', actions: ['cancel', 'interrupt'] })
    f.unblock()
    f.queue.refresh()
    expect(f.deliver).toHaveBeenCalledOnce()
  })

  it('a refused steer is queued with the reason; then Send now and Interrupt and send both still act', () => {
    const f = fixture()
    f.queue.hold(f.item('c1'))
    f.queue.requeue(f.deliver.mock.calls[0]![0], 'cannot steer a review turn')
    expect(f.frames.at(-1)).toMatchObject({ id: 'c1', state: 'queued' })
    expect(f.frames.at(-1).warning).toContain('cannot steer a review turn')
    expect(f.frames.at(-1).cutIn).toBeUndefined()
    // Not cut in again by itself: it waits for the next turn unless asked.
    f.queue.refresh()
    expect(f.deliver).toHaveBeenCalledOnce()
    expect(f.queue.action('c1', 'push')).toBeUndefined()
    expect(f.deliver).toHaveBeenCalledTimes(2)
    f.queue.requeue(f.deliver.mock.calls[1]![0], 'cannot steer a compact turn')
    expect(f.queue.action('c1', 'interrupt')).toBeUndefined()
    expect(f.abort).toHaveBeenCalledOnce()
    f.idle()
    f.queue.next()
    expect(f.deliver).toHaveBeenCalledTimes(3)
  })

  it('answers every action it cannot take, with the reason and the actions that work now', () => {
    const f = fixture()
    f.block()
    f.queue.hold(f.item('held'))
    const before = f.frames.length
    expect(f.queue.action('held', 'push')).toBeUndefined()
    expect(f.frames.length).toBe(before + 1)
    expect(f.frames.at(-1).warning).toMatch(/Send now cannot run right now/)
    expect(f.frames.at(-1).actions).toEqual(['cancel', 'interrupt'])
    expect(f.queue.action('gone', 'push')).toMatch(/no longer waiting/)
    expect(f.queue.action('gone', 'dismiss')).toBeUndefined()
  })
})

it('says so when codex took the interrupt and the turn goes on, and a new press starts over', async () => {
  vi.useFakeTimers()
  try {
    const f = fixture()
    f.queue.hold(f.item('waits'))
    f.queue.interrupt('waits')
    await vi.advanceTimersByTimeAsync(ABORT_GRACE_MS + KEY_SETTLE_MS - 1)
    expect(f.frames.at(-1).warning).toBe(INTERRUPTING)
    f.queue.interrupt('waits')
    await vi.advanceTimersByTimeAsync(1)
    expect(f.frames.at(-1).warning).toBe(INTERRUPTING)
    await vi.advanceTimersByTimeAsync(ABORT_GRACE_MS + KEY_SETTLE_MS)
    expect(f.frames.at(-1)).toMatchObject({ state: 'queued', warning: NOT_INTERRUPTED })
    expect(f.frames.at(-1).actions).toContain('interrupt')
  } finally {
    vi.useRealTimers()
  }
})
