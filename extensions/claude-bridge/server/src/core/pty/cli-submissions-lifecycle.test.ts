import { afterEach, describe, expect, it, vi } from 'vitest'
import { CliSubmissions, type SubmissionTransport } from './cli-submissions'
import { inputActivity } from './input-activity'
import { closeTerminalCommands, driverSettles, settleTerminalCommand } from './terminal-command-receipts'
import type { PtySession } from '../types/pty'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'

vi.mock('./session-input-coordinator', () => ({
  getSessionInputSnapshot: () => ({ rawInputDirty: false, activeKind: null, queuedSubmissions: 0 }),
  isTerminalResponseInput: () => false,
  sessionInputPanelOpen: () => false,
  sessionInputAllowed: () => true,
  submitCoordinatedText: vi.fn(),
}))
vi.mock('./session-io', () => ({ sendToClient: (ws: any, frame: any) => ws.send(frame) }))

function fixture() {
  vi.useFakeTimers()
  const frames: any[] = []
  const session = { id: 's', state: 'running', ws: { send: (f: any) => frames.push(f) } } as unknown as PtySession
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
    () => false,
    () => false,
  )
  return { queue, session, mod, frames }
}

function prompt(text: string, uuid: string): JsonlEntry {
  return {
    type: 'user',
    uuid,
    timestamp: new Date().toISOString(),
    message: { role: 'user', content: text },
  } as JsonlEntry
}

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('submission queue wakeups', () => {
  it('keeps a terminal command safe from restart until a fresh prompt follows Enter', () => {
    const { queue, mod, frames } = fixture()
    let back = true
    Object.assign(mod, { promptWait: () => (back ? undefined : 'Waiting for the prompt') })
    queue.submit('first', '/fake-note harbour')
    back = false
    vi.mocked(mod.submit).mock.calls[0]![3]!()
    expect(frames.at(-1)).toMatchObject({ committed: true })
    expect(queue.pending()).toBe(true)
    back = true
    expect(queue.pending()).toBe(false)
    back = false
    expect(queue.pending()).toBe(false)
    queue.close()
  })
  it('wakes nothing before the first message and after the last one is final', () => {
    const f = fixture()
    expect(vi.getTimerCount()).toBe(0)
    f.queue.submit('a', 'first')
    expect(f.queue.pending()).toBe(true)
    expect(vi.getTimerCount()).toBe(1)
    f.queue.transcript([prompt('first', 'row-a')])
    expect(f.frames.at(-1)).toMatchObject({ id: 'a', state: 'read' })
    vi.advanceTimersByTime(100)
    expect(vi.getTimerCount()).toBe(0)
    f.queue.submit('b', 'second')
    expect(vi.getTimerCount()).toBe(1)
  })

  it('keeps delivering a message that had to wait for the CLI', () => {
    const f = fixture()
    let ready = false
    f.mod.healthy = () => ready
    f.queue.submit('a', 'held')
    expect(f.mod.submit).not.toHaveBeenCalled()
    ready = true
    inputActivity(f.session)
    expect(f.mod.submit).toHaveBeenCalledTimes(1)
  })

  it('stops waking when the session ends with a message still on its way', () => {
    const f = fixture()
    f.queue.submit('a', 'lost')
    ;(f.session as { state: string }).state = 'exited'
    f.queue.close()
    expect(f.frames.at(-1)).toMatchObject({ id: 'a', warning: 'Session ended before delivery was confirmed.' })
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('submission ownership across lifecycle boundaries', () => {
  it('settles an uncertain outcome by its late row only, before a repeated text', () => {
    const f = fixture()
    f.queue.submit('a', 'same question')
    const [, fallback, , accepted, dropped] = vi.mocked(f.mod.submit).mock.calls[0]!
    f.queue.uncertain()
    f.queue.submit('b', 'same question')
    const before = f.frames.length
    accepted?.()
    fallback()
    dropped?.()
    expect(f.frames.slice(before)).toEqual([])
    f.queue.transcript([prompt('same question', 'late-a')])
    expect(f.frames.filter((frame) => frame.id === 'b' && frame.state === 'read')).toEqual([])
    expect(f.frames.findLast((frame) => frame.id === 'a')).toMatchObject({ state: 'read', uuid: 'late-a' })
    f.queue.transcript([prompt('same question', 'stored-b')])
    expect(f.frames.at(-1)).toMatchObject({ id: 'b', state: 'read', uuid: 'stored-b' })
    f.queue.submit('a', 'same question')
    expect(f.frames.at(-1)).toMatchObject({ id: 'a', state: 'read', uuid: 'late-a' })
    expect(f.mod.submit).toHaveBeenCalledTimes(2)
  })

  it('includes a local command awaiting completion in pending and returns it on engine switch', () => {
    const f = fixture()
    driverSettles(f.session)
    f.mod.submit = vi.fn((_text, _fallback, _id, accepted) => {
      accepted?.()
      return true
    })
    f.queue.submit('command', '/compact')
    expect(f.queue.pending()).toBe(true)
    const before = f.frames.length
    expect(f.queue.retire()).toMatchObject({ moved: [], returned: [{ id: 'command', text: '/compact' }] })
    closeTerminalCommands(f.session)
    expect(settleTerminalCommand(f.session, 'compact', '')).toBe(false)
    expect(f.frames.slice(before)).toMatchObject([
      { type: 'streaming:entry', entry: { __compaction: true, __streaming: false } },
    ])
  })

  it('preserves an uncertain outcome across repeated session closure', () => {
    const f = fixture()
    f.queue.submit('a', 'question')
    f.queue.uncertain()
    const before = f.frames.length
    f.queue.close()
    f.queue.close()
    expect(f.frames.slice(before)).toEqual([])
    expect(f.queue.pending()).toBe(false)
  })

  it('only reports not-sent on close when the transport proves withdrawal', () => {
    const f = fixture()
    f.mod.withdrawSubmission = vi.fn(() => true)
    f.queue.submit('a', 'unclaimed question')
    f.queue.close()
    expect(f.mod.withdrawSubmission).toHaveBeenCalledWith('a')
    expect(f.frames.at(-1)).toMatchObject({ id: 'a', state: 'cancelled', rejected: true })
  })

  it('replays a command to a replacement client without transferring ownership or resending its ID', () => {
    const f = fixture()
    driverSettles(f.session)
    f.mod.submit = vi.fn((_text, _fallback, _id, accepted) => {
      accepted?.()
      return true
    })
    f.queue.submit('command', '/compact')
    const second: any[] = []
    f.session.ws = { send: (frame: any) => second.push(frame) } as unknown as PtySession['ws']
    f.queue.replay()
    f.queue.submit('command', '/compact')
    expect(second).toHaveLength(2)
    expect(second.every((frame) => frame.id === 'command' && !frame.committed)).toBe(true)
    expect(settleTerminalCommand(f.session, 'compact', '')).toBe(true)
    expect(second.at(-1)).toMatchObject({ id: 'command', committed: true })
    f.queue.submit('command', '/compact')
    expect(second.at(-1)).toMatchObject({ id: 'command', committed: true })
    expect(f.mod.submit).toHaveBeenCalledTimes(1)
    expect(f.queue.pending()).toBe(false)
  })

  it('does not evict an unresolved late-row tombstone to admit another delivery', () => {
    const f = fixture()
    for (let i = 0; i < 256; i++) {
      f.queue.submit(`id-${i}`, `question ${i}`)
      f.queue.uncertain()
    }
    expect(f.queue.submit('overflow', 'another question')).toBe(true)
    expect(f.frames.at(-1)).toMatchObject({
      id: 'overflow',
      rejected: true,
      warning: expect.stringContaining('receipts'),
    })
    expect(f.queue.ids()).toHaveLength(256)
    expect(f.mod.submit).toHaveBeenCalledTimes(256)
    f.queue.transcript([prompt('question 0', 'late-zero')])
    f.queue.submit('after-row', 'a later question')
    expect(f.mod.submit).toHaveBeenCalledTimes(257)
  })
})

describe('the history a message carries', () => {
  it('goes with the next message when the one that carried it is too long to be sent', () => {
    const f = fixture()
    let carrier: string | undefined
    const carrying = (id: string, text: string) => () => {
      const history = carrier === undefined || carrier === id
      if (history) carrier = id
      return {
        text: history ? `history\n${text}` : text,
        accepted: () => {},
        released: () => {
          if (carrier === id) carrier = undefined
        },
      }
    }
    const long = 'x'.repeat(131_070)
    f.queue.submit('long', long, long, carrying('long', long))
    expect(f.frames.at(-1)).toMatchObject({ id: 'long', state: 'cancelled', rejected: true })
    f.queue.submit('next', 'short', 'short', carrying('next', 'short'))
    expect(vi.mocked(f.mod.submit).mock.calls.at(-1)?.[0]).toBe('history\nshort')
    f.queue.close()
  })
})
