import { expect, it, vi } from 'vitest'
import { CodexHeldSubmissions } from './codex-held-submissions'
import type { PtySession } from '../types/pty'

vi.mock('./session-io', () => ({ sendToClient: (ws: any, frame: any) => ws.send(frame) }))

function fixture() {
  const frames: any[] = []
  const session = {
    id: 'codex',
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
  }
}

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
