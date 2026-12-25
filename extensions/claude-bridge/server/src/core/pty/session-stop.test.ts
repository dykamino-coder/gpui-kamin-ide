import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VirtualPty } from '../codex/virtual-pty'
import type { PtySession } from '../types/pty'
import { IDLE_KILL_ESCALATE_MS, killPtyAndWait, KILL_ESCALATE_MS } from './session-stop'

function fixture() {
  let exited = () => {}
  const dispose = vi.fn()
  const pty = {
    kill: vi.fn(),
    onExit: vi.fn((cb: () => void) => {
      exited = cb
      return { dispose }
    }),
  }
  const session = { id: 'same', state: 'running', pty } as unknown as PtySession
  return { session, pty, dispose, exit: () => exited() }
}

describe('session PTY retirement', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('joins concurrent owners, including one reentering during kill, but leaves a replacement independent', async () => {
    const a = fixture()
    const b = fixture()
    let nested: Promise<void> | undefined
    a.pty.kill.mockImplementationOnce(() => {
      nested = killPtyAndWait(a.session)
    })
    const wait = killPtyAndWait(a.session)
    expect(nested).toBe(wait)
    expect(killPtyAndWait(a.session)).toBe(wait)
    const other = killPtyAndWait(b.session)
    expect(other).not.toBe(wait)
    a.exit()
    b.exit()
    await Promise.all([wait, other])
    expect(killPtyAndWait(a.session)).toBe(wait)
    expect(a.pty.kill).toHaveBeenCalledOnce()
    expect(a.pty.onExit).toHaveBeenCalledOnce()
    expect(a.dispose).toHaveBeenCalledOnce()
    expect(b.pty.kill).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([
    ['a CLI', undefined, KILL_ESCALATE_MS],
    ['an idle CLI', { idle: true }, IDLE_KILL_ESCALATE_MS],
  ])('asks %s to end, kills it after the pause and stops waiting at the deadline', async (_name, options, pause) => {
    const f = fixture()
    const wait = killPtyAndWait(f.session, options)
    vi.advanceTimersByTime(pause - 1)
    expect(f.pty.kill.mock.calls).toEqual([[]])
    vi.advanceTimersByTime(1)
    expect(f.pty.kill.mock.calls).toEqual(process.platform === 'win32' ? [[]] : [[], ['SIGKILL']])
    expect(f.dispose).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1000)
    await wait
    f.exit()
    expect(f.dispose).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('disposes after a synchronous exit and never escalates', async () => {
    const f = fixture()
    f.pty.kill.mockImplementationOnce(f.exit)
    await killPtyAndWait(f.session, { idle: true })
    expect(f.pty.kill.mock.calls).toEqual([[]])
    expect(f.dispose).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not signal a session which has already exited', async () => {
    const f = fixture()
    f.session.state = 'exited'
    await killPtyAndWait(f.session)
    expect(f.pty.kill).not.toHaveBeenCalled()
    expect(f.pty.onExit).not.toHaveBeenCalled()
  })

  it('ends an idle engine without a process of its own once, with no pause', async () => {
    const stop = vi.fn(async () => 0)
    const pty = new VirtualPty({ stop, interrupt() {} })
    const wait = killPtyAndWait({ pty } as unknown as PtySession, { idle: true })
    await vi.advanceTimersByTimeAsync(0)
    await wait
    expect(stop).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })
})
