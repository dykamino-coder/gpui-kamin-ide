import 'reflect-metadata'
import { expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { publishSessionTitle, submitTextToSession } from './session-io'
import { getSessionTitleState } from './session-title'
import { FrameSocket } from './testing/frame-socket'

it.each(['claude', 'codex', 'antigravity'] as const)(
  '%s names an accepted first prompt before native title delivery, retaining higher-ranked names',
  (engine) => {
    const submit = vi.fn()
    const ws = new FrameSocket()
    const session = {
      id: `title-${engine}`,
      tokenId: 'title-delivery',
      engine,
      state: 'running',
      ws,
      lastActivityAt: new Date(),
      sessionTitle: null,
      cliConversationId: null,
      agentInput: { submit, input: () => true },
    } as unknown as PtySession
    const deliver = (text: string, accept = true) => {
      submitTextToSession(session, text)
      if (accept) submit.mock.calls.at(-1)![3]().accepted()
    }
    deliver('/compact')
    expect(session.sessionTitle).toBeNull()
    deliver('Rejected first request', false)
    expect(session.sessionTitle).toBeNull()
    deliver('First accepted request')
    expect(session.sessionTitle).toBe('First accepted request')
    expect(getSessionTitleState(session)?.source).toBe('fallback')
    deliver('Later request never renames')
    expect(session.sessionTitle).toBe('First accepted request')
    publishSessionTitle(session, 'Engine conversation name', 'ai')
    deliver('Another request')
    expect(session.sessionTitle).toBe('Engine conversation name')
    publishSessionTitle(session, 'My chosen name', 'custom')
    publishSessionTitle(session, 'New engine name', 'ai')
    deliver('Last request')
    expect(session.sessionTitle).toBe('My chosen name')
    expect(ws.frames.filter((m) => m.type === 'session:title').map((m) => m.title)).toEqual([
      'First accepted request',
      'Engine conversation name',
      'My chosen name',
    ])
  },
)

it('lets the original transcript prompt replace the temporary title on a resumed chat', () => {
  const submit = vi.fn()
  const session = {
    id: 'resumed-title',
    engine: 'claude',
    state: 'running',
    ws: new FrameSocket(),
    lastActivityAt: new Date(),
    sessionTitle: null,
    agentInput: { submit, input: () => true },
  } as unknown as PtySession
  submitTextToSession(session, 'New request before old history arrives')
  submit.mock.calls[0]![3]().accepted()
  expect(session.sessionTitle).toBe('New request before old history arrives')
  publishSessionTitle(session, 'Original first request', 'prompt')
  expect(session.sessionTitle).toBe('Original first request')
})
