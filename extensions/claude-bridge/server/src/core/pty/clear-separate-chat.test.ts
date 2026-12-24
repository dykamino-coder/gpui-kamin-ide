import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { projectsDir, slugDirOf } from '../conversation/native-paths'
import type { PtySession } from '../types/pty'
import { createCompactLinkStore } from './compact-links'
import { attachSessionJsonlWatcher } from './session-jsonl-wiring'
import { FrameSocket } from './testing/frame-socket'

// Live on 6.3.274 with Claude Code 2.1.354: after `/clear` the chat left was
// recorded as continued by the new one. It disappeared from the history, opened
// as the new chat, and the new chat kept its title.
const row = (uuid: string, parentUuid: string | null, content: string, more = {}) =>
  JSON.stringify({ type: 'user', uuid, parentUuid, isSidechain: false, message: { role: 'user', content }, ...more })
const journal = (...rows: string[]) => rows.join('\n') + '\n'
/** The first rows of a file the CLI creates on `/clear`. */
const clearedJournal = (id: string) => {
  const caveat = randomUUID()
  return journal(
    JSON.stringify({ type: 'mode', mode: 'normal', sessionId: id }),
    row(caveat, null, '<local-command-caveat>x</local-command-caveat>', { isMeta: true }),
    row(randomUUID(), caveat, '<command-name>/clear</command-name>\n<command-args></command-args>'),
  )
}

const cleanups: Array<() => void> = []
afterEach(() => cleanups.splice(0).forEach((clean) => clean()))

async function openChat() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clear-chat-'))
  const settingsDir = path.join(root, 'settings')
  const slug = slugDirOf(settingsDir)
  fs.mkdirSync(slug, { recursive: true })
  const ws = new FrameSocket()
  const session = {
    id: 'live',
    engine: 'claude',
    settingsDir,
    tokenId: 'clear-test',
    userName: 'tester',
    cwd: '/work',
    ws,
    state: 'running',
    sessionTitle: null,
    cliConversationId: null,
    pendingElicitations: new Map(),
    lastActivityAt: new Date(),
  } as unknown as PtySession
  const recordCompactLink = vi.fn()
  attachSessionJsonlWatcher(session, { cwd: '/work' }, 0, { recordCompactLink, engine: 'claude' })
  cleanups.push(() => {
    session.jsonlWatcher?.stop()
    for (const dir of [root, slug]) fs.rmSync(dir, { recursive: true, force: true })
  })
  const [first, question] = [randomUUID(), randomUUID()]
  const history = [row(question, null, 'Fix the parser')]
  fs.writeFileSync(path.join(slug, `${first}.jsonl`), journal(...history))
  await ws.waitForFrame((m) => m.type === 'session:title' && m.title === 'Fix the parser')
  return { ws, slug, session, recordCompactLink, first, question, history }
}

it('starts a separate chat after /clear: the one left keeps its entry, its identity and its title', async () => {
  const chat = await openChat()
  const next = randomUUID()
  const file = path.join(chat.slug, `${next}.jsonl`)
  fs.writeFileSync(file, clearedJournal(next))
  await chat.ws.waitForFrame((m) => m.type === 'session:conversation-id' && m.conversationId === next)
  const moved = chat.ws.frames.filter((m) => ['session:title', 'session:conversation-id'].includes(m.type)).slice(-2)
  expect(moved).toEqual([
    { type: 'session:title', sessionId: 'live', title: '' },
    expect.not.objectContaining({ continues: expect.anything() }),
  ])
  expect(chat.recordCompactLink).not.toHaveBeenCalled()
  expect(chat.session.conversationAliases ?? []).not.toContain(chat.first)
  fs.appendFileSync(file, journal(row(randomUUID(), null, 'Write the release notes')))
  await chat.ws.waitForFrame((m) => m.type === 'session:title' && m.title === 'Write the release notes')
})

it('keeps one chat when a successor journal repeats the history', async () => {
  const chat = await openChat()
  const next = randomUUID()
  fs.writeFileSync(
    path.join(chat.slug, `${next}.jsonl`),
    journal(...chat.history, row(randomUUID(), chat.question, 'Go on')),
  )
  await chat.ws.waitForFrame((m) => m.type === 'session:conversation-id' && m.conversationId === next)
  expect(chat.recordCompactLink).toHaveBeenCalledWith(chat.first, next)
  expect(chat.ws.frames.findLast((m) => m.type === 'session:conversation-id')).toMatchObject({ continues: chat.first })
  expect(chat.session.sessionTitle).toBe('Fix the parser')
})

it('opens the chat left by /clear although an older server linked it to the new one', async () => {
  const slug = path.join(projectsDir(), `links-${randomUUID()}`)
  fs.mkdirSync(slug, { recursive: true })
  cleanups.push(() => fs.rmSync(slug, { recursive: true, force: true }))
  const [before, compacted, cleared] = [randomUUID(), randomUUID(), randomUUID()]
  const question = row(randomUUID(), null, 'Fix the parser')
  fs.writeFileSync(path.join(slug, `${before}.jsonl`), journal(question))
  fs.writeFileSync(path.join(slug, `${compacted}.jsonl`), journal(question, row(randomUUID(), null, 'Go on')))
  fs.writeFileSync(path.join(slug, `${cleared}.jsonl`), clearedJournal(cleared))
  const file = path.join(slug, 'links.json')
  fs.writeFileSync(file, JSON.stringify({ [before]: compacted, [compacted]: cleared }))
  const store = createCompactLinkStore(file)
  await store.load()
  expect(store.follow(before)).toBe(cleared)
  await store.loadFor(before)
  expect(store.follow(before)).toBe(compacted)
  await store.flush()
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ [before]: compacted })
})
