// A hook input names one session from the session's first event on (live
// acceptance 1.0.180, K4): Codex's first UserPromptSubmit came before its
// journal and carried Bridge's id, its later events the thread's.
import { expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'

// Each driver names the native session it opened: Codex its thread from the
// start, the others the one they declared (pty/*-launch.ts openedNativeId).
vi.mock('../pty/engine-drivers', () => ({
  engineDriver: (engine: string) => ({
    openedNativeId: (session: { thread?: string; cliConversationId?: string | null }) =>
      (engine === 'codex' ? session.thread : session.cliConversationId) ?? null,
  }),
}))

import { basePayload } from './bridge-hook-run'

it.each([
  ['codex', { thread: 'native' }],
  ['claude', {}],
  ['antigravity', {}],
])('%s: every event of the session carries one session id', (engine, opened) => {
  const session = {
    id: 'bridge-session',
    engine,
    cwd: '/w',
    cliConversationId: null,
    ...opened,
  } as unknown as PtySession
  const first = basePayload(session, 'UserPromptSubmit')
  session.cliConversationId = 'native'
  for (const event of ['MessageDisplay', 'Stop', 'UserPromptSubmit'])
    expect(basePayload(session, event).session_id).toBe(engine === 'codex' ? first.session_id : 'native')
  expect(basePayload(session, 'Stop').session_id).toBe('native')
  // The id the engine's own callback reports is its session.
  expect(basePayload(session, 'Stop', 'reported').session_id).toBe('reported')
})
