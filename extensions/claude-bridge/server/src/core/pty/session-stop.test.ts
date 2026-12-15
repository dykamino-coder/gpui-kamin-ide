import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VirtualPty } from '../codex/virtual-pty'
import type { PtySession } from '../types/pty'
import { hardKillSignal, killPtyAndWait, KILL_ESCALATE_MS } from './session-stop'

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

  it('disposes a lost exit subscription at the original deadline', async () => {
    const f = fixture()
    const wait = killPtyAndWait(f.session)
    vi.advanceTimersByTime(KILL_ESCALATE_MS)
    expect(f.pty.kill.mock.calls).toEqual(process.platform === 'win32' ? [[undefined]] : [[undefined], ['SIGKILL']])
    expect(f.dispose).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1000)
    await wait
    f.exit()
    expect(f.dispose).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('disposes after an immediate synchronous exit and never escalates', async () => {
    const f = fixture()
    f.pty.kill.mockImplementationOnce(f.exit)
    await killPtyAndWait(f.session, { immediate: true })
    expect(f.pty.kill.mock.calls).toEqual([[hardKillSignal(f.session)]])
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

  it('preserves the immediate virtual engine signal even on Windows', async () => {
    const stop = vi.fn(async () => 0)
    const pty = new VirtualPty({ stop, interrupt() {} })
    const wait = killPtyAndWait({ pty } as unknown as PtySession, { immediate: true })
    await vi.advanceTimersByTimeAsync(0)
    await wait
    expect(stop).toHaveBeenCalledWith('SIGKILL')
    expect(vi.getTimerCount()).toBe(0)
  })
})
