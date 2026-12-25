import 'reflect-metadata'
import { expect, it, vi } from 'vitest'
import { submitTextToSession } from '../pty/session-io'
import { FrameSocket } from '../pty/testing/frame-socket'
import type { PtySession } from '../types/pty'
import { takeWake, wakeText } from './hook-wake'

it.each(['codex', 'antigravity'] as const)(
  '%s: only the turn a hook got is told that a hook asked for it',
  (engine) => {
    const submit = vi.fn()
    const session = {
      id: `wake-${engine}`,
      engine,
      state: 'running',
      ws: new FrameSocket(),
      lastActivityAt: new Date(),
      sessionTitle: 'Named',
      agentInput: { submit, input: () => true },
    } as unknown as PtySession
    const wake = wakeText('Stop', 'The build is red.')
    const taken = () => submit.mock.calls.at(-1)![3]().accepted()

    session.state = 'exited'
    submitTextToSession(session, wake)
    expect(submit).not.toHaveBeenCalled()
    session.state = 'running'
    submitTextToSession(session, wake) // reached the engine's queue, was refused there
    expect(takeWake(session)).toBe(false)

    taken()
    expect([takeWake(session), takeWake(session)]).toEqual([true, false])

    // Stopped before its end: the next turn is the person's.
    submitTextToSession(session, wake)
    taken()
    submitTextToSession(session, '/compact')
    taken()
    submitTextToSession(session, 'Do something else')
    taken()
    expect(takeWake(session)).toBe(false)
  },
)
