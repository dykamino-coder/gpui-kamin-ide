// Live acceptance 1.0.182 (final round): right after a server restart the
// admin list showed no title for a resumed Claude chat until its client
// re-attached; the server had forgotten its titles and the paged replay had not
// reached a title record. A resumed conversation is titled from its transcript.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { computeProjectSlug } from '../conversation/native-paths'
import { unifiedLogPath } from '../conversation/conversation-ref'
import { acceptSessionTitle } from './session-title'
import { seedResumedSessionTitle } from './session-title-resume'

vi.mock('./session-io', () => ({ publishSessionTitle: vi.fn() }))

const roots: string[] = []
afterAll(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true })
})
const user = (text: string) => JSON.stringify({ type: 'user', message: { role: 'user', content: text } })
const assistant = (text: string) =>
  JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } })
const rows = [user('List the files in the folder'), assistant('Done'), user('Now the second question'), assistant('OK')]

function nativeSession(nativeId: string): PtySession {
  const settingsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-title-'))
  roots.push(settingsDir)
  const dir = path.join(settingsDir, 'projects', computeProjectSlug(settingsDir))
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${nativeId}.jsonl`), rows.join('\n') + '\n')
  // The watcher has not declared the conversation yet: no cliConversationId.
  return { tokenId: 'resume-owner', settingsDir, cliConversationId: null, sessionTitle: null } as unknown as PtySession
}

it('titles a resumed native conversation by its first prompt before any client attaches', async () => {
  const session = nativeSession('native-after-restart')
  await seedResumedSessionTitle(session, [undefined, 'native-after-restart'], acceptSessionTitle)
  expect(session.sessionTitle).toBe('List the files in the folder')
  // The seeded title yields to the engine's own title and to a human name.
  acceptSessionTitle(session, 'Folder listing', 'ai')
  expect(session.sessionTitle).toBe('Folder listing')
  acceptSessionTitle(session, 'My chat', 'custom')
  expect(session.sessionTitle).toBe('My chat')
})

// Published 1.0.182 after a server restart: the next prompt renamed the chat.
it('keeps a recovered first prompt when a later prompt arrives', async () => {
  const session = nativeSession('restart-then-prompt')
  await seedResumedSessionTitle(session, ['restart-then-prompt'], acceptSessionTitle)
  acceptSessionTitle(session, 'Reply with only: OK', 'prompt')
  expect(session.sessionTitle).toBe('List the files in the folder')
})

it('titles a resumed unified conversation from its log', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resume-unified-'))
  roots.push(dir)
  const conversation = { id: 'unified-after-restart', dir }
  const file = unifiedLogPath(conversation as never)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, rows.join('\n') + '\n')
  const session = { tokenId: 'resume-owner', conversation, sessionTitle: null } as unknown as PtySession
  await seedResumedSessionTitle(session, [], acceptSessionTitle)
  expect(session.sessionTitle).toBe('List the files in the folder')
})

it('keeps the title this server last gave the conversation, with its rank', async () => {
  const killed = {
    tokenId: 'resume-owner',
    cliConversationId: 'remembered',
    sessionTitle: null,
  } as unknown as PtySession
  acceptSessionTitle(killed, 'Human name', 'custom')
  const session = nativeSession('remembered')
  await seedResumedSessionTitle(session, ['remembered'], acceptSessionTitle)
  expect(session.sessionTitle).toBe('Human name')
  acceptSessionTitle(session, 'Engine topic', 'ai')
  expect(session.sessionTitle).toBe('Human name')
})

it('does not replace a title that arrived meanwhile, and gives nothing without a transcript', async () => {
  const session = nativeSession('arrived-meanwhile')
  const read = seedResumedSessionTitle(session, ['arrived-meanwhile'], acceptSessionTitle)
  acceptSessionTitle(session, 'Engine topic', 'ai')
  await read
  expect(session.sessionTitle).toBe('Engine topic')
  const empty = nativeSession('other-id')
  await seedResumedSessionTitle(empty, ['missing-id'], acceptSessionTitle)
  expect(empty.sessionTitle).toBeNull()
  const fresh = nativeSession('fresh-id')
  await seedResumedSessionTitle(fresh, [undefined, undefined], acceptSessionTitle)
  expect(fresh.sessionTitle).toBeNull()
})
