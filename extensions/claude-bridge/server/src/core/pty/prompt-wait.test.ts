import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { whenPromptReady, setSessionPromptReady, clearSessionInputState } from './session-input-coordinator'
import { nextPrompt, promptClosed } from './prompt-wait'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

it('separates current readiness from future signals, even for equal chat IDs', async () => {
  const a = { id: 'same' } as PtySession
  const b = { id: 'same' } as PtySession
  setSessionPromptReady(a, true)
  await whenPromptReady(a, 100)
  const first = nextPrompt(a, 100)
  const second = nextPrompt(a, 100)
  const peer = whenPromptReady(b, 100)
  expect(vi.getTimerCount()).toBe(3)
  setSessionPromptReady(a, true)
  await Promise.all([first, second])
  expect(vi.getTimerCount()).toBe(1)
  clearSessionInputState(b)
  await peer
  expect(promptClosed(a)).toBe(false)
  expect(promptClosed(b)).toBe(true)
  expect(vi.getTimerCount()).toBe(0)
})

it('keeps later waiters when an earlier deadline expires', async () => {
  const session = {} as PtySession
  const expired = nextPrompt(session, 10)
  const waiting = nextPrompt(session, 100)
  await vi.advanceTimersByTimeAsync(10)
  await expired
  expect(vi.getTimerCount()).toBe(1)
  setSessionPromptReady(session, true)
  await waiting
  expect(vi.getTimerCount()).toBe(0)
})
