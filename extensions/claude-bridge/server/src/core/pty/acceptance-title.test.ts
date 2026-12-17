import { testDirectorySync } from '../../../test-support/test-directory.mts'
// The chat title is the user's first prompt, for every engine and across an
// engine switch (live acceptance 1.0.180, K2): a switch must not name the chat
// after the assistant's newest text or the context Bridge adds to a prompt.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { withLeadingContextBlock } from '../engine/handoff'
import { unifiedLogPath } from '../conversation/conversation'
import { acceptSessionTitle, carrySessionTitle, extractTranscriptTitle } from './session-title'
import { deriveSessionTitleAsync } from './session-rename'

let home: string
beforeAll(() => {
  home = testDirectorySync(path.join(os.tmpdir(), 'bridge-title-'))
  vi.spyOn(os, 'homedir').mockReturnValue(home)
})
afterAll(() => {
  vi.restoreAllMocks()
  fs.rmSync(home, { recursive: true, force: true })
})

const user = (text: string, extra: object = {}) => ({
  type: 'user',
  message: { role: 'user', content: text },
  ...extra,
})
const assistant = (text: string) => ({
  type: 'assistant',
  message: { role: 'assistant', content: [{ type: 'text', text }] },
})
const peer = (text: string) => user(`<teammate-message teammate_id="op5-a">\n${text}\n</teammate-message>`)

const journal = () => [
  user('Goal: the earlier requests of this chat', { isMeta: true }),
  user(withLeadingContextBlock('My first request about the parser', 'history of the chat before the switch')),
  peer('OP5-A is available'),
  user('My next request'),
  assistant('Goal: start OP5-A and OP5-B on haiku, then shut down'),
  { type: 'ai-title', aiTitle: 'Goal: an engine summary' },
]

it.each(['claude', 'codex', 'antigravity'])(
  '%s keeps the first prompt as the title through an engine switch',
  (engine) => {
    const session = { engine, sessionTitle: null } as unknown as PtySession
    for (const entry of journal()) {
      const title = extractTranscriptTitle(entry as unknown as JsonlEntry)
      if (title) acceptSessionTitle(session, title.title, title.source)
    }
    expect(session.sessionTitle).toBe('My first request about the parser')
    const joining = { engine: 'codex', sessionTitle: null } as unknown as PtySession
    carrySessionTitle(session, joining, acceptSessionTitle)
    acceptSessionTitle(joining, 'Goal: the joining engine summary', 'ai')
    acceptSessionTitle(joining, 'Reply with only: OP5-C3-SW', 'prompt')
    expect(joining.sessionTitle).toBe('My first request about the parser')
  },
)

it('names a switched chat without a title after its first prompt, also when the journal tail holds none', async () => {
  const dir = testDirectorySync(path.join(home, 'conv-'))
  const conversation = { id: 'shared-chat', dir }
  const file = unifiedLogPath(conversation)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  // A teammate chat: after the first prompt, well over 64 KB of peer reports,
  // then the assistant's own summary last.
  const rows: object[] = [
    user('Start OP5-A and OP5-B on haiku'),
    ...Array.from({ length: 400 }, (_, i) => peer(`report ${i} ${'x'.repeat(300)}`)),
  ]
  rows.push(assistant('Goal: start OP5-A and OP5-B on haiku, then shut down'))
  fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n')
  const session = { engine: 'codex', conversation, cwd: dir, sessionTitle: null } as unknown as PtySession
  expect(await deriveSessionTitleAsync(session)).toBe('Start OP5-A and OP5-B on haiku')
})
