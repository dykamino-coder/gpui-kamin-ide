import { afterEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { beginConfiguration, deferUntilConfigured } from './session-configuration-gate'
import { CodexHeldSubmissions } from './codex-held-submissions'
import {
  clearSessionInputState,
  getSessionInputSnapshot,
  setSessionPromptReady,
  submitCoordinatedText,
  writeCoordinatedInput,
} from './session-input-coordinator'

afterEach(() => vi.useRealTimers())

it('only the replacement socket can release queued work', () => {
  const session = {} as PtySession
  const oldReady = beginConfiguration(session)
  const resume = vi.fn()
  deferUntilConfigured(session, 'queue', resume)
  const ready = beginConfiguration(session)
  oldReady()
  expect(resume).not.toHaveBeenCalled()
  ready()
  expect(resume).toHaveBeenCalledOnce()
})

it.each(['claude', 'antigravity'] as const)(
  'holds %s messages in order until synchronization succeeds',
  async (engine) => {
    vi.useFakeTimers()
    const write = vi.fn()
    const session = {
      engine,
      state: 'running',
      pty: { write, onData: () => ({ dispose() {} }) },
      ws: { readyState: 0 },
    } as unknown as PtySession
    setSessionPromptReady(session, true)
    const ready = beginConfiguration(session)
    submitCoordinatedText(session, 'first')
    submitCoordinatedText(session, 'second')
    await vi.advanceTimersByTimeAsync(20_000)
    expect(write).not.toHaveBeenCalled()
    expect(getSessionInputSnapshot(session).queuedSubmissions).toBe(2)
    ready()
    await vi.advanceTimersByTimeAsync(5000)
    const output = write.mock.calls.map(([data]) => data).join('')
    expect(output.indexOf('first')).toBeGreaterThanOrEqual(0)
    expect(output.indexOf('second')).toBeGreaterThan(output.indexOf('first'))
    clearSessionInputState(session)
  },
)

it('holds Codex successors and preserves steering of its ongoing turn', () => {
  vi.stubEnv('CLAUDE_PROXY_DISABLE_SEND_CUT_IN', '1') // successors wait for the turn (Send now on request)
  const session = { id: 's', ws: { readyState: 0 } } as PtySession
  let busy = true
  const delivered: string[] = []
  const queue = new CodexHeldSubmissions(
    session,
    () => busy,
    (item) => delivered.push(item.id),
  )
  const ready = beginConfiguration(session)
  const item = (id: string) => ({ id, text: id, userText: id, createdAt: Date.now() })
  expect(queue.hold(item('steer'))).toBe(true)
  queue.steer('steer')
  expect(delivered).toEqual(['steer'])
  queue.hold(item('next'))
  busy = false
  queue.next()
  queue.steer('next')
  expect(delivered).toEqual(['steer'])
  ready()
  expect(delivered).toEqual(['steer', 'next'])
  vi.unstubAllEnvs()
})

it('holds typed successor input with its budget while allowing cancellation', () => {
  const write = vi.fn()
  const session = { state: 'running', pty: { write }, ws: { readyState: 0 } } as unknown as PtySession
  setSessionPromptReady(session, true)
  const ready = beginConfiguration(session)
  writeCoordinatedInput(session, 'next turn\r')
  expect(write).not.toHaveBeenCalled()
  writeCoordinatedInput(session, '\x03')
  expect(write).toHaveBeenCalledExactlyOnceWith('\x03')
  writeCoordinatedInput(session, 'after cancellation\r')
  ready()
  expect(write).toHaveBeenLastCalledWith('after cancellation\r')
  expect(write).toHaveBeenCalledTimes(2)
  clearSessionInputState(session)
})

it('holds input buffered before reattachment when the current submission finishes', async () => {
  vi.useFakeTimers()
  const write = vi.fn()
  const session = {
    engine: 'claude',
    state: 'running',
    pty: { write, onData: () => ({ dispose() {} }) },
    ws: { readyState: 0 },
  } as unknown as PtySession
  setSessionPromptReady(session, true)
  submitCoordinatedText(session, 'current')
  writeCoordinatedInput(session, 'successor\r')
  const ready = beginConfiguration(session)
  await vi.advanceTimersByTimeAsync(5000)
  expect(write.mock.calls.flat().join('')).not.toContain('successor')
  ready()
  expect(write.mock.calls.flat().join('')).toContain('successor')
  clearSessionInputState(session)
})
