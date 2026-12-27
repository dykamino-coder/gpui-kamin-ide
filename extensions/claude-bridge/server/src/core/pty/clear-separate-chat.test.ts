import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { projectsDir, slugDirOf } from '../conversation/native-paths'
import type { PtySession } from '../types/pty'
import { createCompactLinkStore } from './compact-links'
import { sessionConversationIds } from './session-conversation-owner'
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
  // Opened from the history after an earlier compaction.
  chat.session.launchConfig = { cwd: '/work', resumeConversationId: chat.first }
  chat.session.conversationAliases = ['before-compaction']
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
  // Opening the chat left does not land in this session.
  expect(sessionConversationIds(chat.session)).toEqual([next, next])
  fs.appendFileSync(file, journal(row(randomUUID(), null, 'Write the release notes')))
  await chat.ws.waitForFrame((m) => m.type === 'session:title' && m.title === 'Write the release notes')
})

it('keeps two chats of one folder apart while both are open', async () => {
  const chat = await openChat()
  const next = randomUUID()
  chat.session.jsonlWatcher!.poke!({ session_id: next, source: 'clear' })
  const cleared = path.join(chat.slug, `${next}.jsonl`)
  fs.writeFileSync(cleared, clearedJournal(next))
  await chat.ws.waitForFrame((m) => m.type === 'session:conversation-id' && m.conversationId === next)
  // The chat left is opened from the history: its file is older than the new chat's.
  const left = path.join(chat.slug, `${chat.first}.jsonl`)
  const ws = new FrameSocket()
  const own = { id: 'reopened', ws, cliConversationId: chat.first, jsonlWatcher: undefined }
  const reopened = { ...chat.session, ...own } as unknown as PtySession
  attachSessionJsonlWatcher(reopened, { cwd: '/work', resumeConversationId: chat.first }, 0, {
    recordCompactLink: vi.fn(),
    engine: 'claude',
  })
  cleanups.push(() => reopened.jsonlWatcher?.stop())
  reopened.jsonlWatcher!.poke!({ session_id: chat.first, source: 'resume' })
  await ws.waitForFrame((m) => m.type === 'jsonl:status' && m.replayComplete)
  expect(reopened.jsonlWatcher!.getFilePath()).toBe(left)
  // Each writes on, and another /clear in the first tab starts a third chat.
  fs.appendFileSync(left, journal(row(randomUUID(), chat.question, 'Go on with the parser')))
  const third = randomUUID()
  chat.session.jsonlWatcher!.poke!({ session_id: third, source: 'clear' })
  fs.writeFileSync(path.join(chat.slug, `${third}.jsonl`), clearedJournal(third))
  await chat.ws.waitForFrame((m) => m.type === 'session:conversation-id' && m.conversationId === third)
  await new Promise((resolve) => setTimeout(resolve, 1500))
  expect(reopened.jsonlWatcher!.getFilePath()).toBe(left)
  expect(path.basename(chat.session.jsonlWatcher!.getFilePath()!)).toBe(`${third}.jsonl`)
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

const branchedJournal = (id: string, of: string, rows: string[]) =>
  journal(
    ...rows.map((text) => {
      const copy = JSON.parse(text) as { uuid: string }
      return JSON.stringify({ ...copy, sessionId: id, forkedFrom: { sessionId: of, messageUuid: copy.uuid } })
    }),
  )

// Live, 1.1.7: after /branch the original chat opened as the branch.
it('starts a separate chat after /branch, and the original stays openable', async () => {
  const chat = await openChat()
  const next = randomUUID()
  fs.writeFileSync(path.join(chat.slug, `${next}.jsonl`), branchedJournal(next, chat.first, chat.history))
  await chat.ws.waitForFrame((m) => m.type === 'session:conversation-id' && m.conversationId === next)
  expect(chat.ws.frames.findLast((m) => m.type === 'session:conversation-id')).not.toHaveProperty('continues')
  expect(chat.recordCompactLink).not.toHaveBeenCalled()
  expect(sessionConversationIds(chat.session)).not.toContain(chat.first)
})

it.each(['/clear', '/branch'])(
  'opens the chat left by %s although an older server linked it to the new one',
  async (command) => {
    const slug = path.join(projectsDir(), `links-${randomUUID()}`)
    fs.mkdirSync(slug, { recursive: true })
    cleanups.push(() => fs.rmSync(slug, { recursive: true, force: true }))
    const [before, compacted, cleared] = [randomUUID(), randomUUID(), randomUUID()]
    const question = row(randomUUID(), null, 'Fix the parser')
    fs.writeFileSync(path.join(slug, `${before}.jsonl`), journal(question))
    const goOn = row(randomUUID(), null, 'Go on')
    fs.writeFileSync(path.join(slug, `${compacted}.jsonl`), journal(question, goOn))
    const started =
      command === '/clear' ? clearedJournal(cleared) : branchedJournal(cleared, compacted, [question, goOn])
    fs.writeFileSync(path.join(slug, `${cleared}.jsonl`), started)
    const file = path.join(slug, 'links.json')
    fs.writeFileSync(file, JSON.stringify({ [before]: compacted, [compacted]: cleared }))
    const store = createCompactLinkStore(file)
    await store.load()
    expect(store.follow(before)).toBe(cleared)
    await store.loadFor(before)
    expect(store.follow(before)).toBe(compacted)
    await store.flush()
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ [before]: compacted })
  },
)

// Live, 9efc796f2: a reopened branch was linked to the chat it was made of, and
// after a server restart its tab opened that chat.
it('opens a branch although a server linked it to the chat it was made of', async () => {
  const slug = path.join(projectsDir(), `links-${randomUUID()}`)
  fs.mkdirSync(slug, { recursive: true })
  cleanups.push(() => fs.rmSync(slug, { recursive: true, force: true }))
  const [original, branch] = [randomUUID(), randomUUID()]
  const question = row(randomUUID(), null, 'Fix the parser')
  fs.writeFileSync(path.join(slug, `${original}.jsonl`), journal(question))
  fs.writeFileSync(path.join(slug, `${branch}.jsonl`), branchedJournal(branch, original, [question]))
  const file = path.join(slug, 'links.json')
  fs.writeFileSync(file, JSON.stringify({ [branch]: original }))
  const store = createCompactLinkStore(file)
  await store.loadFor(branch)
  expect(store.follow(branch)).toBe(branch)
  await store.flush()
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({})
})
