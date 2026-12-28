// Messages sent during a turn, and "Interrupt and send" on one of them: the CLI
// reads what it was given between its steps, and runs it first when interrupted.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import type { CliModTransport } from './cli-mod-transport'
import { SessionCliControl } from './session-cli-control'
import { clearSessionInputState } from './session-input-coordinator'

interface Row {
  type: string
  id?: string
  state?: string
  warning?: string
  actions?: string[]
  cutIn?: boolean
  committed?: boolean
}

let session: PtySession
beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  clearSessionInputState(session)
  vi.clearAllTimers()
  vi.useRealTimers()
})

function chat(steersQueue = true) {
  const frames: Row[] = []
  session = {
    id: 's',
    engine: 'claude',
    state: 'running',
    pty: { write() {}, onData: () => ({ dispose() {} }) },
    ws: { readyState: 1, bufferedAmount: 0, send: (frame: string) => frames.push(JSON.parse(frame)) },
  } as unknown as PtySession
  const steer = vi.fn<NonNullable<CliModTransport['steer']>>(() => true)
  const mod = {
    holdsWhileBusy: true,
    steersQueue,
    healthy: () => true,
    whenEmpty: () => {},
    submit: vi.fn(() => true),
    steer,
    withdrawSubmission: () => false,
    abort: vi.fn(() => true),
  } as unknown as CliModTransport
  const control = new SessionCliControl(session, mod)
  mod.onTurn(null)
  control.nativeStatus('idle')
  mod.onTurn('first')
  const stored = (text: string) =>
    control.transcript([
      {
        type: 'user',
        uuid: text,
        timestamp: new Date().toISOString(),
        message: { role: 'user', content: text },
      } as never,
    ])
  return {
    control,
    mod,
    stored,
    send: (...texts: string[]) => texts.forEach((text) => control.submit(text, text)),
    states: (id: string) => frames.filter((frame) => frame.id === id).map((frame) => frame.state),
    steer,
    steered: () => steer.mock.calls.map(([text]) => text),
    row: (id: string) => frames.findLast((frame) => frame.type === 'session:submission' && frame.id === id),
  }
}

describe('a CLI with a queue of its own', () => {
  it('gets every message during the turn, each of which can still interrupt it', () => {
    const f = chat()
    f.send('first', 'second', 'third')
    expect(f.steered()).toEqual(['first', 'second', 'third'])
    expect(f.row('third')).toMatchObject({ state: 'sending', cutIn: true, actions: ['interrupt'] })
    f.stored('first')
    f.stored('second')
    expect(f.row('second')).toMatchObject({ state: 'read', actions: [] })
  })

  it('keeps what it holds across an interruption: nothing is sent twice or called unconfirmed', () => {
    const f = chat()
    f.send('first', 'second')
    f.control.action('second', 'interrupt')
    expect(f.mod.abort).toHaveBeenCalledOnce()
    // The interrupted turn takes neither text, and the CLI runs them next.
    f.mod.onUncertain('first')
    f.mod.onUncertain('second')
    f.mod.onTurn(null)
    vi.advanceTimersByTime(200)
    f.mod.onTurn('next')
    f.stored('first')
    expect(f.row('second')).toMatchObject({ state: 'sending', actions: ['interrupt'] })
    f.stored('second')
    expect(f.states('first')).not.toContain('uncertain')
    expect(f.states('second').at(-1)).toBe('read')
    expect(f.steered()).toEqual(['first', 'second'])
    expect(f.mod.submit).not.toHaveBeenCalled()
  })

  it('says so when it stays idle and has stored none of them', () => {
    const f = chat()
    f.send('first', 'second')
    f.mod.onUncertain('first')
    f.mod.onTurn(null)
    f.control.nativeStatus('idle')
    vi.advanceTimersByTime(4000)
    expect(f.states('first')).not.toContain('uncertain')
    vi.advanceTimersByTime(2000)
    expect(f.row('first')).toMatchObject({ state: 'uncertain' })
    expect(f.row('second')).toMatchObject({ state: 'uncertain' })
  })

  it('gets a command that it runs beside the turn at once, and keeps one that waits for the end', () => {
    const f = chat()
    f.send('first', '/cost')
    expect(f.steered()).toEqual(['first', '/cost'])
    expect(f.row('/cost')).toMatchObject({ state: 'sending' })
    expect(f.row('/cost')?.cutIn).toBeUndefined()
    f.steer.mock.calls[1]![1]()
    expect(f.row('/cost')).toMatchObject({ state: 'fallback', committed: true })
    f.send('second', '/compact')
    expect(f.steered()).toEqual(['first', '/cost', 'second'])
    expect(f.row('/compact')).toMatchObject({ state: 'queued' })
  })

  it('takes a command back into the queue when a dialog opened before it was typed', () => {
    const f = chat()
    f.send('/cost')
    f.control.nativeStatus('blocked')
    f.steer.mock.calls[0]![4]!()
    expect(f.row('/cost')).toMatchObject({ state: 'queued' })
    f.control.nativeStatus('working')
    f.control.replay()
    expect(f.steered()).toEqual(['/cost', '/cost'])
  })

  it('holds sixteen at most; the next one waits where it can be cancelled', () => {
    const f = chat()
    f.send(...Array.from({ length: 17 }, (_, i) => `m${i}`))
    expect(f.steered()).toHaveLength(16)
    expect(f.row('m16')).toMatchObject({ state: 'queued', actions: ['cancel', 'interrupt'] })
    expect(f.row('m16')?.warning).toMatch(/earlier message/)
    f.stored('m0')
    expect(f.steered().at(-1)).toBe('m16')
  })
})

describe('a CLI that takes one message at a time', () => {
  it('goes into the turn that starts with the message the CLI already held', () => {
    const f = chat(false)
    f.send('earlier', 'later')
    expect(f.steered()).toEqual(['earlier'])
    f.control.action('later', 'interrupt')
    f.mod.onTurn(null)
    f.mod.onTurn('second')
    f.stored('earlier')
    expect(f.steered()).toEqual(['earlier', 'later'])
    expect(f.row('later')).toMatchObject({ state: 'sending' })
  })
})
