import { expect, it } from 'vitest'
import type { PtySession } from '../types/pty'
import {
  acceptSessionTitle,
  extractTranscriptTitle,
  parseOscSessionTitle,
  sanitizeSessionTitle,
  titleSnippet,
} from './session-title'

it.each(['claude', 'codex', 'antigravity'] as const)(
  '%s keeps engine and manual titles above later prompts and cached names',
  (engine) => {
    const session = { engine, tokenId: 'owner', sessionTitle: null } as PtySession
    acceptSessionTitle(session, 'First question', 'prompt')
    expect(session.sessionTitle).toBe('First question')
    const source = engine === 'claude' ? 'osc' : 'ai'
    acceptSessionTitle(session, 'Engine topic', source)
    for (const prompt of ['Second question', 'Third question']) acceptSessionTitle(session, prompt, 'prompt')
    expect(session.sessionTitle).toBe('Engine topic')
    acceptSessionTitle(session, 'Human topic', 'custom')
    acceptSessionTitle(session, 'Late engine topic', source)
    acceptSessionTitle(session, 'Last question', 'prompt')
    expect(session.sessionTitle).toBe('Human topic')
  },
)

it('cleans pasted-content wrappers once for prompt, engine and explicit titles', () => {
  const wrapped = '<pasted_content id="private-identifier">В6 Matrix</pasted_content>'
  expect(titleSnippet(wrapped)).toBe('В6 Matrix')
  expect(sanitizeSessionTitle(wrapped)).toBe('В6 Matrix')
  expect(parseOscSessionTitle(`✳ ${wrapped}`)).toBe('В6 Matrix')
  expect(sanitizeSessionTitle('<pasted_content id="private-identifier"></pasted_content>')).toBeNull()
})

it('replays a cached native name without promoting a prompt echo to a human rename', () => {
  const row = { type: 'ai-title', aiTitle: 'Saved native name', nativeSaved: true } as any
  const cached = extractTranscriptTitle(row)!
  const session = { tokenId: 'owner', sessionTitle: null } as PtySession
  acceptSessionTitle(session, cached.title, cached.source)
  acceptSessionTitle(session, 'Replayed prompt', 'prompt')
  expect(session.sessionTitle).toBe('Saved native name')
  acceptSessionTitle(session, 'Claude console topic', 'osc')
  expect(session.sessionTitle).toBe('Claude console topic')
})
