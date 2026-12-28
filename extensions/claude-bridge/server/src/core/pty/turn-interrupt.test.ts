import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import type { CliModTransport } from './cli-mod-transport'
import { SessionCliControl } from './session-cli-control'
import { clearSessionInputState } from './session-input-coordinator'
import { interruptClaudeTurn } from './claude-turn'
import { writeInputToSession } from './session-io'
import { INTERRUPTED, INTERRUPTING } from './submission-cut-in'
import { ABORT_GRACE_MS, KEY_SETTLE_MS, NOT_INTERRUPTED, REPEAT_MS } from './turn-interrupt'

interface Frame {
  type: string
  id?: string
  warning?: string
}

const sessions: PtySession[] = []
beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  for (const session of sessions.splice(0)) clearSessionInputState(session)
  vi.clearAllTimers()
  vi.useRealTimers()
})

/** A session whose CLI has the mod (Claude), or reports only its status (Antigravity). */
function chat(engine: 'claude' | 'antigravity' = 'claude') {
  const frames: Frame[] = []
  const written: string[] = []
  const session = {
    id: 's',
    engine,
    state: 'running',
    pty: { write: (data: string) => written.push(data), onData: () => ({ dispose() {} }) },
    ws: { readyState: 1, bufferedAmount: 0, send: (frame: string) => frames.push(JSON.parse(frame)) },
    onUserInterrupt: vi.fn(),
  } as unknown as PtySession
  sessions.push(session)
  const mod = {
    holdsWhileBusy: true,
    healthy: () => true,
    whenEmpty: () => {},
    submit: vi.fn(() => true),
    steer: vi.fn(() => true),
    withdrawSubmission: () => false,
    abort: vi.fn<CliModTransport['abort']>(() => true),
  } as unknown as CliModTransport
  const control =
    engine === 'claude'
      ? new SessionCliControl(session, mod)
      : new SessionCliControl(session, undefined, undefined, { holdQueue: true, programStatusApp: 'agy' })
  if (engine === 'claude') mod.onTurn(null)
  control.nativeStatus('idle')
  const row = (id = 'm') => frames.findLast((frame) => frame.type === 'session:submission' && frame.id === id)
  return {
    session,
    mod,
    control,
    row,
    ctrlC: () => written.filter((data) => data.includes('\x03')).length,
    activity: () => frames.findLast((frame) => frame.type === 'session:activity'),
    /** Presses the button; true when the press was answered with a frame of that row. */
    press(id = 'm') {
      const before = frames.length
      control.action(id, 'interrupt')
      return frames.slice(before).some((frame) => frame.id === id)
    },
    stop: () =>
      interruptClaudeTurn(
        's',
        () => session,
        (_id, data) => writeInputToSession(session, data),
      ),
  }
}

describe('Interrupt and send, and Stop', () => {
  it.each(['claude', 'antigravity'] as const)(
    '%s: work without a turn id takes one Ctrl+C for ten presses, and every press is answered',
    (engine) => {
      const f = chat(engine)
      f.control.nativeStatus('working')
      f.control.submit('hello', 'm')
      expect(f.row()).toMatchObject({ state: 'queued', actions: expect.arrayContaining(['interrupt']) })
      for (let i = 0; i < 10; i++) {
        expect(f.press()).toBe(true)
        expect(f.row()?.warning).toBe(INTERRUPTING)
        vi.advanceTimersByTime(200)
      }
      expect(f.ctrlC()).toBe(1)
      expect(f.mod.abort).not.toHaveBeenCalled()
      expect(f.session.onUserInterrupt).toHaveBeenCalledOnce()
    },
  )

  it('a turn that outlives the mod’s abort takes one Ctrl+C', () => {
    const f = chat()
    f.mod.onTurn('turn')
    f.control.nativeStatus('working')
    f.mod.steerWait = () => 'held'
    f.control.submit('hello', 'm')
    for (let i = 0; i < 10; i++) {
      expect(f.press()).toBe(true)
      vi.advanceTimersByTime(ABORT_GRACE_MS / 10 - 1)
    }
    expect(f.mod.abort).toHaveBeenCalledOnce()
    expect(f.ctrlC()).toBe(0)
    vi.advanceTimersByTime(ABORT_GRACE_MS)
    expect(f.ctrlC()).toBe(1)
  })

  it('an abort the mod refuses takes the key at once', () => {
    const f = chat()
    f.mod.onTurn('turn')
    vi.mocked(f.mod.abort).mockImplementation((_turn, refused) => (refused(), true))
    f.control.interrupt()
    expect(f.ctrlC()).toBe(1)
  })

  it('an abort that ends the turn leaves the terminal alone, also when the next turn runs', () => {
    const f = chat()
    f.mod.onTurn('turn')
    f.control.interrupt()
    f.mod.onTurn(null)
    f.mod.onTurn('next')
    vi.advanceTimersByTime(ABORT_GRACE_MS + KEY_SETTLE_MS)
    expect(f.ctrlC()).toBe(0)
  })

  it('says so when the work goes on, and a new press tries again', () => {
    const f = chat()
    f.control.nativeStatus('working')
    f.control.submit('hello', 'm')
    f.press()
    vi.advanceTimersByTime(KEY_SETTLE_MS)
    expect(f.row()).toMatchObject({ state: 'queued', warning: NOT_INTERRUPTED })
    expect(f.press()).toBe(true)
    expect(f.row()?.warning).toBe(INTERRUPTING)
    expect(f.ctrlC()).toBe(2)
  })

  it('sends the message once the interrupted work ended', () => {
    const f = chat()
    f.control.nativeStatus('working')
    f.control.submit('hello', 'm')
    expect(f.mod.submit).not.toHaveBeenCalled()
    f.press()
    f.control.nativeStatus('idle')
    expect(f.mod.submit).toHaveBeenCalledOnce()
  })

  it('repeated presses do not end the turn of the message that was next', () => {
    const f = chat()
    f.mod.onTurn('turn')
    f.mod.steerWait = () => 'held'
    f.control.submit('hello', 'm')
    f.press()
    f.mod.onTurn('next')
    for (let i = 0; i < 5; i++) {
      expect(f.press()).toBe(true)
      expect(f.row()?.warning).toBe(INTERRUPTED)
    }
    expect(f.mod.abort).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(REPEAT_MS)
    f.press()
    expect(f.mod.abort).toHaveBeenCalledTimes(2)
  })

  it('says that the turn compacts first, and stops saying so', () => {
    const f = chat()
    f.mod.onTurn('turn')
    f.mod.steerWait = () => 'held'
    f.mod.onInputState('compacting')
    f.control.submit('hello', 'm')
    expect(f.row()?.warning).toContain('compacting the conversation')
    f.mod.onInputState('turn')
    expect(f.row()?.warning).toBe('Waiting for the CLI to finish its current turn.')
  })

  it.each(['turn', 'compacting'])(
    'keeps one text while the button is pressed again and the next work is %s',
    (work) => {
      const f = chat()
      f.mod.onTurn('turn')
      f.mod.steerWait = () => 'held'
      f.control.submit('hello', 'm')
      f.press()
      f.mod.onTurn('next')
      const shown: string[] = []
      for (let i = 0; i < 5; i++) {
        f.mod.onInputState(work as 'turn' | 'compacting')
        shown.push(f.row()!.warning!)
        expect(f.press()).toBe(true)
        shown.push(f.row()!.warning!)
      }
      expect(new Set(shown.slice(1)).size).toBe(1)
      expect(shown[1]).toContain(work === 'turn' ? INTERRUPTED : 'compacting the conversation')
    },
  )

  it('repeated Stop writes no second Ctrl+C into the prompt it freed', () => {
    const f = chat()
    f.control.nativeStatus('working')
    f.stop()
    f.control.nativeStatus('idle')
    for (let i = 0; i < 5; i++) f.stop()
    expect(f.ctrlC()).toBe(1)
    vi.advanceTimersByTime(REPEAT_MS)
    f.stop()
    expect(f.ctrlC()).toBe(2)
  })
})

describe('work the CLI does without a turn', () => {
  it('shows a compaction as work, holds the message and offers no Send now', () => {
    const f = chat()
    f.mod.onInputState('command')
    f.control.submit('hello', 'm')
    expect(f.activity()).toMatchObject({ isWorking: true, promptReady: false })
    expect(f.row()).toMatchObject({ state: 'queued', actions: ['cancel', 'interrupt'] })
    expect(f.mod.steer).not.toHaveBeenCalled()
    f.mod.onInputState('ready')
    expect(f.activity()).toMatchObject({ isWorking: false, promptReady: true })
    expect(f.mod.submit).toHaveBeenCalledOnce()
  })

  it('a turn read before its end and reported after it does not hold the queue', () => {
    const f = chat()
    f.mod.onTurn('turn')
    f.control.nativeStatus('done')
    f.mod.onTurn(null)
    f.mod.onInputState('turn')
    expect(f.control.busy()).toBe(false)
  })

  it('a background agent’s status that arrives late does not hold the queue, a new command does', () => {
    const f = chat()
    f.mod.onTurn('turn')
    f.control.nativeStatus('working')
    f.mod.onTurn(null)
    f.mod.onInputState('ready')
    f.control.nativeStatus('working')
    expect(f.control.busy()).toBe(false)
    f.mod.onInputState('command')
    expect(f.control.busy()).toBe(true)
    f.mod.onInputState('ready')
    vi.advanceTimersByTime(1000)
    f.control.nativeStatus('working')
    expect(f.control.busy()).toBe(true)
  })
})
