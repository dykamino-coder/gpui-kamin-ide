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

// Live acceptance 1.0.182-b (TITLE-DEFAULT-NAME-182): a 1.0.182 candidate IDE
// stored its automatic "Session 112" as a saved title record, and replaying it
// outranked the first prompt for good. Such records are not a title source.
it.each(['claude', 'codex', 'antigravity'] as const)(
  '%s: a stored IDE "Session N" record never pins the title; prompt, then engine, then human',
  (engine) => {
    const replay = (session: PtySession, rows: object[]) => {
      for (const row of rows) {
        const title = extractTranscriptTitle(row as any)
        if (title) acceptSessionTitle(session, title.title, title.source)
      }
    }
    const stored = { type: 'ai-title', aiTitle: 'Session 112', nativeSaved: true }
    expect(extractTranscriptTitle(stored as any)).toBeNull()
    const prompt = { type: 'user', message: { role: 'user', content: 'List the files in the folder' } }
    const session = { engine, tokenId: 'owner', sessionTitle: null } as PtySession
    replay(session, [stored, prompt, stored])
    expect(session.sessionTitle).toBe('List the files in the folder')
    replay(session, [{ type: 'ai-title', aiTitle: 'Folder listing' }, stored])
    expect(session.sessionTitle).toBe('Folder listing')
    replay(session, [{ type: 'custom-title', customTitle: 'My chat' }, stored, { type: 'ai-title', aiTitle: 'Later' }])
    expect(session.sessionTitle).toBe('My chat')
    // Restart: a new session replaying the same transcript lands on the human name.
    const restarted = { engine, tokenId: 'owner', sessionTitle: null } as PtySession
    replay(restarted, [
      stored,
      prompt,
      { type: 'ai-title', aiTitle: 'Folder listing' },
      { type: 'custom-title', customTitle: 'My chat' },
      stored,
    ])
    expect(restarted.sessionTitle).toBe('My chat')
  },
)

it('names a chat after a shell command without the markup of the CLI', () => {
  expect(titleSnippet('<bash-input>git status</bash-input>')).toBe('git status')
})
