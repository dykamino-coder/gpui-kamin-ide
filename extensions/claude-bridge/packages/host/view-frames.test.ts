import { describe, expect, it } from 'vitest'
import { stateKind, ViewFrames } from './view-frames'

// One quiet Haiku turn as the KaminIDE chat page got it (live 11.12, trimmed):
// the server restates the capability and the hook state on every CLI change.
const cap = { type: 'session:submission', sessionId: 's1', id: '', capable: true, retryable: false }
const idle = { rawTitle: '', isWorking: false, hookDriven: true, promptReady: true, waiting: false }
const busy = { rawTitle: '', isWorking: true, hookDriven: true, promptReady: false, waiting: false }
const receipt = (state: string) => ({ type: 'session:submission', sessionId: 's1', id: 'm1', state })
const out = (data: string, mark: number) => ['pty-output', 'tab', data, mark] as const
const turn: Array<readonly unknown[]> = [
  ['session:submission', 'tab', receipt('queued')],
  ['session:submission', 'tab', receipt('sending')],
  ['session:submission', 'tab', cap], ['session:activity', 'tab', idle], out('a', 1),
  out('b', 2), ['session:submission', 'tab', cap], ['session:activity', 'tab', idle], out('c', 3),
  ['session:submission', 'tab', cap], ['session:activity', 'tab', busy], out('d', 4),
  ['jsonl-entries', 'tab', [{ uuid: 'u1' }]],
  ['session:submission', 'tab', receipt('sending')],
  ['session:submission', 'tab', cap], ['session:activity', 'tab', busy],
  ['session:submission', 'tab', receipt('read')],
  out('e', 5), ['streaming-entry', 'tab', { uuid: 'a1' }], ['session:usage', 'tab', { in: 1 }],
  ['session:submission', 'tab', cap], ['session:activity', 'tab', busy],
  ['session:submission', 'tab', cap], ['session:activity', 'tab', idle], out('f', 6),
  ['session:submission', 'tab', cap], ['session:activity', 'tab', idle],
  ['jsonl-entries', 'tab', [{ uuid: 'a1' }]],
]

/** What a chat page holds of a chat after the frames it got. */
function page(frames: Array<readonly unknown[]>) {
  const state = { capable: undefined as unknown, activity: undefined as unknown, receipts: [] as unknown[], other: [] as unknown[] }
  for (const [channel, , payload, ...rest] of frames) {
    const kind = stateKind(String(channel), payload)
    if (kind === 'capability') state.capable = (payload as { capable: boolean }).capable
    else if (kind === 'activity') state.activity = payload
    else if (channel === 'session:submission') state.receipts.push(payload)
    else state.other.push([channel, payload, ...rest])
  }
  return state
}

describe('ViewFrames', () => {
  it('gives each restated state once and every other frame in order, and the page ends where it would', () => {
    const frames = new ViewFrames<object>()
    const view = {}
    const given: Array<readonly unknown[]> = []
    for (const frame of turn) {
      frames.observe(String(frame[0]), frame.slice(1))
      if (frames.admit(view, String(frame[0]), frame.slice(1))) given.push(frame)
      // At every point the page holds what it would hold had it got everything.
      expect(page(given)).toEqual(page(turn.slice(0, turn.indexOf(frame) + 1)))
    }
    const count = (channel: string) => given.filter(([c]) => c === channel).length
    expect(count('session:submission')).toBe(5)
    expect(count('session:activity')).toBe(5)
    expect(given.filter(([c]) => c !== 'session:submission' && c !== 'session:activity'))
      .toEqual(turn.filter(([c]) => c !== 'session:submission' && c !== 'session:activity'))
    expect(given.length).toBeLessThan(turn.length - 7)
  })

  it('a receipt sends the hook state again (it can make the prompt ready), not the capability', () => {
    const frames = new ViewFrames<object>()
    const view = {}
    const admit = (channel: string, payload: unknown) => frames.admit(view, channel, ['tab', payload])
    expect([admit('session:activity', idle), admit('session:submission', cap)]).toEqual([true, true])
    expect(admit('session:submission', receipt('read'))).toBe(true)
    expect([admit('session:activity', idle), admit('session:submission', cap)]).toEqual([true, false])
  })

  it('a frame that can reset the chat on the page, a forgotten view or another view all get the state again', () => {
    const frames = new ViewFrames<object>()
    const a = {}, b = {}
    expect(frames.admit(a, 'session:activity', ['tab', idle])).toBe(true)
    expect(frames.admit(b, 'session:activity', ['tab', idle])).toBe(true)
    expect(frames.admit(a, 'session:activity', ['other', idle])).toBe(true)
    frames.admit(a, 'connection-state-changed', ['tab', { status: 'connected' }])
    expect(frames.admit(a, 'session:activity', ['tab', idle])).toBe(true)
    frames.admit(a, 'tab:list-changed', [[], 2])
    expect(frames.admit(a, 'session:activity', ['other', idle])).toBe(true)
    frames.forget(b)
    expect(frames.admit(b, 'session:activity', ['tab', idle])).toBe(true)
    expect(frames.admit(b, 'session:activity', ['tab', idle])).toBe(false)
  })

  it('never skips a terminal-title state, a capability with a snapshot, or a receipt', () => {
    const frames = new ViewFrames<object>()
    const view = {}
    const title = { rawTitle: '✳ Done', isWorking: false }
    const known = { ...cap, known: ['m1'] }
    for (let i = 0; i < 2; i++) {
      expect(frames.admit(view, 'session:activity', ['tab', title])).toBe(true)
      expect(frames.admit(view, 'session:submission', ['tab', known])).toBe(true)
      expect(frames.admit(view, 'session:submission', ['tab', receipt('read')])).toBe(true)
    }
  })

  it('a hidden page forgets closed consoles and their state before the next reveal', () => {
    const frames = new ViewFrames<object>()
    const view = {}
    for (const id of ['old', 'open']) {
      frames.admit(view, 'session:activity', [id, idle])
      frames.miss(view, { channel: 'pty-output', args: [id, 'text'] })
      frames.miss(view, { channel: 'jsonl-entries', args: [id, []] })
    }
    frames.forgetChat(view, 'old')
    expect(frames.takeMissed([view])).toEqual({ consoles: ['open'], rows: ['open'] })
    expect(frames.admit(view, 'session:activity', ['old', idle])).toBe(true)
    expect(frames.admit(view, 'session:activity', ['open', idle])).toBe(false)
  })

  it('a chat needs its console output on every page until its hooks report, and again after its CLI ends', () => {
    const frames = new ViewFrames<object>()
    expect(frames.outputNeeded('tab')).toBe(true)
    frames.observe('session:activity', ['tab', idle])
    expect(frames.outputNeeded('tab')).toBe(false)
    frames.observe('session-restarted', ['tab', { inPlace: true }])
    expect(frames.outputNeeded('tab')).toBe(false)
    for (const [channel, payload] of [['pty-exit', 0], ['session-restarted', {}], ['tab:closed', undefined]] as const) {
      frames.observe('session:activity', ['tab', idle])
      frames.observe(channel, ['tab', payload])
      expect(frames.outputNeeded('tab')).toBe(true)
    }
  })
})
