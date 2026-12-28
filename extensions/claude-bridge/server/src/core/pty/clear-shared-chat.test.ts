import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { promptProjection, recordAttachmentRow } from './attachment-rows'
import { unifiedLogPath } from '../conversation/conversation-ref'
import { deleteFromLayout } from '../conversation/delete-conversation.test-support'
import { activeSegment, loadManifest, saveManifest, type ConversationSegment } from '../conversation/manifest'
import { slugDirOf, transcriptPathOf } from '../conversation/native-paths'
import type { PtySession } from '../types/pty'
import { followReportedChat, leaveSharedConversation } from './leave-conversation'
import { sessionConversationIds } from './session-conversation-owner'
import { attachSessionJsonlWatcher } from './session-jsonl-wiring'
import { FrameSocket } from './testing/frame-socket'

const row = (content: string, parentUuid: string | null = null) =>
  JSON.stringify({ type: 'user', uuid: randomUUID(), parentUuid, message: { role: 'user', content } }) + '\n'
const cleared = () => row('<command-name>/clear</command-name>')
const read = (file: string) => fs.readFileSync(file, 'utf8')

const cleanups: Array<() => void> = []
afterEach(() => cleanups.splice(0).forEach((clean) => clean()))

/** A chat that began on ChatGPT and runs on Claude now. */
function sharedChat(back = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-clear-'))
  const [id, native] = [randomUUID(), randomUUID()]
  const ref = { id, dir: path.join(root, id) }
  const settingsDir = path.join(root, 'claude')
  fs.mkdirSync(settingsDir, { recursive: true })
  for (const dir of [ref.dir, settingsDir]) fs.mkdirSync(slugDirOf(dir), { recursive: true })
  const segment = (more: Partial<ConversationSegment>): ConversationSegment => ({
    engine: 'claude',
    nativeId: null,
    settingsDir,
    model: null,
    startedAt: new Date().toISOString(),
    pump: { file: null, pos: 0 },
    ...more,
  })
  const log = unifiedLogPath(ref)
  fs.writeFileSync(log, row('Said to ChatGPT'))
  const file = transcriptPathOf(settingsDir, native)
  fs.writeFileSync(file, row('Said to Claude'))
  const first = segment({ engine: 'codex', nativeId: 'thread', settingsDir: path.join(root, 'codex') })
  const second = segment({ nativeId: native, pump: { file, pos: 0 } })
  const segments = back ? [{ ...second }, first, second] : [first, second]
  saveManifest({ version: 1, ...ref, createdAt: new Date().toISOString(), segments, active: segments.length - 1 })
  cleanups.push(() => {
    for (const dir of [slugDirOf(ref.dir), slugDirOf(settingsDir), root])
      fs.rmSync(dir, { recursive: true, force: true })
  })
  return { ref, native, settingsDir, log, file }
}

function open(chat: ReturnType<typeof sharedChat>, resume = true) {
  const ws = new FrameSocket()
  const config = { cwd: '/work', resumeConversationId: resume ? chat.native : undefined, conversation: chat.ref }
  const session = {
    id: randomUUID(),
    engine: 'claude',
    settingsDir: chat.settingsDir,
    conversation: chat.ref,
    launchConfig: config,
    tokenId: 'clear-test',
    userName: 'tester',
    cwd: '/work',
    ws,
    state: 'running',
    sessionTitle: null,
    cliConversationId: chat.ref.id,
    pendingElicitations: new Map(),
    lastActivityAt: new Date(),
  } as unknown as PtySession
  attachSessionJsonlWatcher(session, config, 0, { recordCompactLink: vi.fn(), engine: 'claude' })
  cleanups.push(() => {
    session.jsonlWatcher?.stop()
    session.segmentPump?.stop()
  })
  return { ws, session }
}
const clear = (session: PtySession, id: string) => {
  session.jsonlWatcher!.poke!({ session_id: id, source: 'clear' })
  followReportedChat(session, 'clear', id)
}

it('moves the session out of a chat of several engines, which stays whole', async () => {
  const chat = sharedChat()
  const { ws, session } = open(chat)
  await vi.waitFor(() => expect(read(chat.log)).toContain('Said to Claude'))
  fs.appendFileSync(chat.file, row('Last words before the clear'))
  const next = randomUUID()
  clear(session, next)
  const file = transcriptPathOf(chat.settingsDir, next)
  fs.writeFileSync(file, cleared())
  await ws.waitForFrame((m) => m.type === 'session:conversation-id' && m.conversationId === next)
  expect(ws.frames.findLast((m) => m.type === 'session:conversation-id')).not.toHaveProperty('continues')
  expect(session.conversation).toBeUndefined()
  expect(new Set(sessionConversationIds(session))).toEqual(new Set([next]))
  // What is said now is shown from the new chat's own transcript.
  fs.appendFileSync(file, row('A fresh start'))
  await ws.waitForFrame((m) => m.type === 'jsonl:entries' && JSON.stringify(m).includes('A fresh start'))
  const log = read(chat.log)
  expect(log).toContain('Last words before the clear')
  expect(log).not.toContain('/clear')
  expect(activeSegment(loadManifest(chat.ref.dir)!)).toMatchObject({ nativeId: chat.native, pump: { file: chat.file } })
})

it('opens the chat left without the words of the new one', async () => {
  const chat = sharedChat()
  const { session } = open(chat)
  const next = randomUUID()
  clear(session, next)
  const file = transcriptPathOf(chat.settingsDir, next)
  fs.writeFileSync(file, cleared() + row('A fresh start'))
  const reopened = open(chat)
  followReportedChat(reopened.session, 'resume', chat.native)
  fs.appendFileSync(chat.file, row('Back to the old work'))
  await vi.waitFor(() => expect(read(chat.log)).toContain('Back to the old work'))
  fs.appendFileSync(file, row('Meanwhile in the new chat'))
  reopened.session.segmentPump!.flush()
  expect(read(chat.log)).not.toMatch(/fresh start|Meanwhile/)
  expect(activeSegment(loadManifest(chat.ref.dir)!).nativeId).toBe(chat.native)
})

it('keeps a known journal until the engine reports the clear', () => {
  const chat = sharedChat()
  const { session } = open(chat)
  const next = randomUUID()
  fs.writeFileSync(transcriptPathOf(chat.settingsDir, next), cleared())
  session.segmentPump!.flush()
  expect(read(chat.log)).not.toContain('/clear')
  clear(session, next)
  expect(activeSegment(loadManifest(chat.ref.dir)!).nativeId).toBe(chat.native)
})

it('takes back a transcript copied before the engine reported the clear', () => {
  const chat = sharedChat()
  // A fresh launch does not know a native ID until the first hook.
  const { session } = open(chat, false)
  const next = randomUUID()
  // The listing breaks equal mtimes by filename. A random UUID cannot order these writes.
  const earlier = new Date(Date.now() - 1_000)
  fs.utimesSync(chat.file, earlier, earlier)
  fs.writeFileSync(transcriptPathOf(chat.settingsDir, next), cleared())
  session.segmentPump!.flush()
  expect(activeSegment(loadManifest(chat.ref.dir)!).nativeId).toBe(next)
  clear(session, next)
  const segment = activeSegment(loadManifest(chat.ref.dir)!)
  expect(segment).toMatchObject({ nativeId: chat.native, previousNativeIds: [], pump: { file: chat.file } })
})

it('deletes the chat left and keeps the new one', async () => {
  const chat = sharedChat()
  const { session } = open(chat)
  const next = randomUUID()
  clear(session, next)
  const file = transcriptPathOf(chat.settingsDir, next)
  fs.writeFileSync(file, cleared())
  await deleteFromLayout(chat.ref.dir, () => true)
  expect(fs.existsSync(chat.file)).toBe(false)
  expect(fs.existsSync(chat.log)).toBe(false)
  expect(fs.existsSync(file)).toBe(true)
  expect(fs.existsSync(chat.settingsDir)).toBe(true)
})

// ChatGPT and Antigravity: Bridge writes their transcripts and names the next one.
it('moves on to the transcript Bridge writes for the next chat', async () => {
  const chat = sharedChat()
  const { ws, session } = open(chat)
  await vi.waitFor(() => expect(read(chat.log)).toContain('Said to Claude'))
  await ws.waitForFrame((m) => m.type === 'jsonl:entries')
  const next = randomUUID()
  leaveSharedConversation(session, next, true)
  const file = transcriptPathOf(chat.settingsDir, next)
  fs.writeFileSync(file, row('A fresh start'))
  expect(session.jsonlWatcher!.followFixedTranscript!(file)).toBe(true)
  await ws.waitForFrame((m) => m.type === 'jsonl:entries' && JSON.stringify(m).includes('A fresh start'))
  expect(read(chat.log)).not.toContain('A fresh start')
  expect(session.launchConfig?.conversation).toBeUndefined()
})

it('keeps a reported journal rotation in the same chat', async () => {
  const chat = sharedChat()
  const { session } = open(chat)
  followReportedChat(session, 'resume', chat.native)
  await vi.waitFor(() => expect(read(chat.log)).toContain('Said to Claude'))
  const next = randomUUID()
  const file = transcriptPathOf(chat.settingsDir, next)
  fs.writeFileSync(file, row('Compacted history'))
  followReportedChat(session, 'compact', next)
  session.segmentPump!.flush()
  expect(read(chat.log)).toContain('Compacted history')
  expect(session.conversation).toEqual(chat.ref)
})
// The CLI writes the branch before SessionStart (source fork). A partial
// copy is also how a branch from an earlier turn starts.
it.each([
  { back: true, rewind: false },
  { back: false, rewind: true },
])('keeps a fork separate after switching engines ($back, rewind $rewind)', async ({ back, rewind }) => {
  const chat = sharedChat(back)
  const text = 'Files\n/tmp/branch.txt'
  const drop = JSON.parse(row(text))
  const cut = { type: 'system', subtype: 'compact_boundary', uuid: randomUUID() }
  fs.appendFileSync(chat.log, JSON.stringify(drop) + '\n' + JSON.stringify(cut) + '\n')
  const { session, ws } = open(chat)
  recordAttachmentRow(session, { text, attachmentDisplay: { kinds: ['file'] } }, drop.uuid)
  followReportedChat(session, 'resume', chat.native)
  fs.appendFileSync(chat.file, row('Last turn'))
  await vi.waitFor(() => expect(read(chat.log)).toContain('Last turn'))
  const next = randomUUID()
  const file = transcriptPathOf(chat.settingsDir, next)
  const map = (line: string) => {
    const entry = JSON.parse(line)
    const forkedFrom = { sessionId: chat.native, messageUuid: entry.uuid }
    return JSON.stringify({ ...entry, uuid: randomUUID(), sessionId: next, forkedFrom })
  }
  const copied = read(chat.file)
    .trim()
    .split('\n')
    .slice(0, rewind ? 1 : 2)
    .map(map)
  fs.writeFileSync(file, copied.join('\n') + '\n')
  session.segmentPump!.flush()
  session.jsonlWatcher!.poke!({ session_id: next, source: 'fork' })
  await followReportedChat(session, 'fork', next)
  const ref = session.conversation!
  cleanups.push(() => fs.rmSync(slugDirOf(ref.dir), { recursive: true, force: true }))
  expect(ref.id).not.toBe(chat.ref.id)
  await ws.waitForFrame((m) => m.type === 'session:conversation-id' && m.conversationId === ref.id && !m.continues)
  expect(new Set(sessionConversationIds(session))).toEqual(new Set([ref.id]))
  fs.appendFileSync(file, row('ONLYBRANCH'))
  await ws.waitForFrame((m) => m.type === 'jsonl:entries' && JSON.stringify(m).includes('ONLYBRANCH'))
  const reopened = open(chat)
  followReportedChat(reopened.session, 'resume', chat.native)
  reopened.session.segmentPump!.flush()
  expect(read(chat.log)).not.toMatch(/ONLYBRANCH|forkedFrom/)
  expect(activeSegment(loadManifest(chat.ref.dir)!)).toMatchObject({ nativeId: chat.native, pump: { file: chat.file } })
  expect(read(file).includes('Last turn')).toBe(!rewind)
  const shown = read(unifiedLogPath(ref))
  expect(shown).toContain(cut.uuid)
  expect(promptProjection(ref.dir)(drop).attachmentKinds).toEqual(['file'])
  expect(shown.includes('Last turn')).toBe(!rewind)
  expect(shown).toContain('ONLYBRANCH')
  expect(shown).toContain('Said to ChatGPT')
})
