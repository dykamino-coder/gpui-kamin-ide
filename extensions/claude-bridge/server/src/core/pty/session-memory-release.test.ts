import 'reflect-metadata'
import { afterEach, expect, it, vi } from 'vitest'
import { finalizeSessionTeardown, sessions } from './session-core'
import { declareConversationIdentity } from './session-conversation-identity'
import { registeredTimerCounts } from '../utils/registered-timers'
import type { PtySession } from '../types/pty'

afterEach(() => {
  sessions.clear()
  vi.useRealTimers()
})

it('releases unacknowledged identity retries when retired running sessions finalize', () => {
  vi.useFakeTimers()
  for (let round = 0; round < 6; round++) {
    const retired = []
    for (let index = 0; index < 50; index++) {
      const id = `retired-${round}-${index}`
      const session = {
        id,
        state: 'running',
        engine: 'claude',
        pty: {},
        ws: { readyState: 1, send: vi.fn() },
        settingsDir: '',
        cwd: '',
        mcpLog: [],
        childSessions: [],
        registeredTools: [],
        registeredResources: [],
        registeredResourceTemplates: [],
        registeredPrompts: [],
        outputBuffer: [],
        isRestarting: true,
      } as unknown as PtySession
      sessions.set(id, session)
      declareConversationIdentity(session, 'synthetic-native')
      // Avoid transcript archiving: identity ownership is independent of it.
      session.cliConversationId = null
      finalizeSessionTeardown(id, 'pty-exit', 0)
      retired.push(session)
    }
    const timersAtClose = registeredTimerCounts().byKind['core.pty.session-conversation-identity']?.deadlines ?? 0
    vi.advanceTimersByTime(3000)
    expect(timersAtClose).toBe(0)
    expect(sessions.size).toBe(0)
    expect(retired.every((session) => vi.mocked(session.ws!.send).mock.calls.length === 1)).toBe(true)
  }
})
