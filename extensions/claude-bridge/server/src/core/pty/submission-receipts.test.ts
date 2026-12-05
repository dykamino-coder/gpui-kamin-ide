import { describe, expect, it, vi } from 'vitest'
import type { PtySession } from './types'
import {
  beginSubmissionDelivery,
  dismissSubmissionReceipt,
  publishSubmission,
  registerSubmission,
  replaySubmissionReceipt,
  replaySubmissionReceipts,
  submissionContext,
} from './submission-receipts'

vi.mock('./session-io', () => ({ sendToClient: (ws: any, frame: any) => ws.send(frame) }))

function fixture(engine = 'codex') {
  const frames: any[] = []
  const session = { id: 'session', engine, ws: { send: (frame: any) => frames.push(frame) } } as unknown as PtySession
  const publish = (state: string, extra = {}) =>
    publishSubmission(session, {
      type: 'session:submission',
      sessionId: session.id,
      id: 'id',
      state,
      text: 'original',
      ...extra,
    })
  return { session, frames, publish }
}
function context() {
  return {
    owner: { scope: 'workspace', tabId: 'tab', generation: 4 },
    attachments: [
      { id: 'managed', path: '/draft/image.png', ownership: 'managed' as const },
      { id: 'file', path: '/project/readme.txt', ownership: 'user' as const },
    ],
  }
}

describe('common submission receipts', () => {
  it.each(['claude', 'codex', 'antigravity'])('keeps Dismiss terminal on %s without a queue', (engine) => {
    const f = fixture(engine)
    f.publish('uncertain', { warning: 'Not signed in' })
    expect(dismissSubmissionReceipt(f.session, 'id')).toBe(true)
    f.frames.length = 0
    // Reattach swaps the socket; replay is the same for a reloaded panel or another host client.
    f.session.ws = { send: (frame: any) => f.frames.push(frame) } as any
    replaySubmissionReceipts(f.session)
    expect(replaySubmissionReceipt(f.session, 'id')).toBe(true)
    f.publish('read', { uuid: 'late-ack' })
    f.publish('uncertain', { warning: 'late-error' })
    expect(dismissSubmissionReceipt(f.session, 'id')).toBe(true)
    expect(f.frames).toHaveLength(5)
    for (const frame of f.frames) {
      expect(frame).toMatchObject({ id: 'id', state: 'cancelled', committed: true })
      expect(frame).not.toHaveProperty('text')
      expect(frame.warning).toBeUndefined()
    }
  })

  it.each(['claude', 'codex', 'antigravity'])(
    'answers Dismiss for a client-only ID after replacing the %s PTY',
    (engine) => {
      const f = fixture(engine)
      expect(dismissSubmissionReceipt(f.session, 'client-only')).toBe(true)
      expect(f.frames.at(-1)).toMatchObject({
        id: 'client-only',
        state: 'cancelled',
        committed: true,
        receiptMissing: true,
      })
      f.frames.length = 0
      f.session.ws = { send: (frame: any) => f.frames.push(frame) } as any
      replaySubmissionReceipts(f.session)
      publishSubmission(f.session, { id: 'client-only', state: 'uncertain', text: 'late stale callback' })
      expect(f.frames).toHaveLength(2)
      expect(f.frames.every((frame) => frame.state === 'cancelled' && frame.committed && !('text' in frame))).toBe(true)
    },
  )

  it('does not let Dismiss cancel a queued message', () => {
    const f = fixture()
    f.publish('queued')
    expect(dismissSubmissionReceipt(f.session, 'id')).toBe(false)
    expect(f.frames.at(-1).state).toBe('queued')
  })

  it('keeps dismissed IDs terminal after the ordinary replay window rolls over', () => {
    const f = fixture()
    f.publish('uncertain')
    dismissSubmissionReceipt(f.session, 'id')
    for (let i = 0; i < 300; i++) {
      publishSubmission(f.session, {
        type: 'session:submission',
        id: `later-${i}`,
        state: 'read',
        text: `message ${i}`,
      })
    }
    f.publish('uncertain', { warning: 'late error' })
    expect(f.frames.at(-1)).toMatchObject({ id: 'id', state: 'cancelled', committed: true })
    expect(f.frames.at(-1)).not.toHaveProperty('text')
    expect(replaySubmissionReceipt(f.session, 'id')).toBe(true)
  })

  it('suppresses duplicate asynchronous native delivery before the first receipt', () => {
    const f = fixture()
    registerSubmission(f.session, 'id', 'original')
    expect(replaySubmissionReceipt(f.session, 'id')).toBe(false)
    beginSubmissionDelivery(f.session, 'id')
    expect(replaySubmissionReceipt(f.session, 'id')).toBe(true)
    expect(f.frames).toHaveLength(0)
  })

  it('retains an actionable uncertain receipt while later receipts roll over', () => {
    const f = fixture()
    f.publish('uncertain')
    for (let i = 0; i < 300; i++) {
      publishSubmission(f.session, { id: `later-${i}`, state: 'read', text: `message ${i}` })
    }
    expect(dismissSubmissionReceipt(f.session, 'id')).toBe(true)
    expect(f.frames.at(-1)).toMatchObject({ id: 'id', state: 'cancelled', committed: true })
  })

  it.each(['claude', 'codex', 'antigravity'])(
    'replays the original %s restore context only as a snapshot',
    (engine) => {
      const f = fixture(engine)
      const accepted = context()
      registerSubmission(f.session, 'id', 'original', accepted)
      accepted.owner.generation++
      accepted.attachments.reverse()
      registerSubmission(f.session, 'id', 'replacement', { ...context(), attachments: [] })
      f.publish('cancelled', { text: 'replacement', rejected: true })
      const restore = f.frames.at(-1).restore
      expect(restore).toEqual({
        ...context(),
        text: 'original',
        submissionId: 'id',
        operationId: 'submission:id:restore',
      })
      replaySubmissionReceipts(f.session)
      expect(f.frames.at(-1).restore).toEqual(restore)
      expect(f.frames.at(-1).snapshot).toBe(true)
      replaySubmissionReceipt(f.session, 'id')
      expect(f.frames.at(-1).restore).toEqual(restore)
      expect(f.frames.at(-1).snapshot).toBe(true)
      f.publish('cancelled', { rejected: true })
      expect(f.frames.at(-1).restore).toEqual(restore)
      expect(f.frames.at(-1).snapshot).not.toBe(true)
      const copied = submissionContext(f.session, 'id')!
      copied.attachments!.pop()
      expect(submissionContext(f.session, 'id')).toEqual(context())
    },
  )

  it('retains only the dismissed ID, without text or attachment ownership', () => {
    const f = fixture()
    registerSubmission(f.session, 'id', 'private draft', context())
    f.publish('uncertain')
    dismissSubmissionReceipt(f.session, 'id')
    expect(submissionContext(f.session, 'id')).toBeUndefined()
    expect(f.frames.at(-1)).toEqual({
      type: 'session:submission',
      sessionId: 'session',
      id: 'id',
      state: 'cancelled',
      committed: true,
      cancelable: false,
    })
  })

  it('copies the original owner to a replacement engine receipt', () => {
    const old = fixture('claude'),
      next = fixture('antigravity')
    registerSubmission(old.session, 'id', 'original', context())
    registerSubmission(next.session, 'id', 'original', submissionContext(old.session, 'id'))
    next.publish('cancelled', { rejected: true })
    expect(next.frames.at(-1).restore.owner).toEqual(context().owner)
  })

  it.each([
    null,
    {},
    { ...context(), attachments: [context().attachments[0], context().attachments[0]] },
    { ...context(), owner: { scope: 'w', tabId: 'tab', generation: -1 } },
  ])('rejects malformed ownership %j', (value) => {
    const f = fixture()
    registerSubmission(f.session, 'id', 'original', value)
    f.publish('cancelled', { rejected: true })
    expect(f.frames.at(-1)).not.toHaveProperty('restore')
  })
})
