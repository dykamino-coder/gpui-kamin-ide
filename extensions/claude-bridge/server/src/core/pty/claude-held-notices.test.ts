import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const holder = vi.hoisted(() => ({ dataDir: '' }))
vi.mock('../stats/database/lifecycle', () => ({ getDataDir: () => holder.dataDir }))

import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { nativeTranscriptPath } from '../conversation/native-paths'
import { buildSwitchEntry } from '../conversation/switch-record'
import { readLogEntries, type LogItem } from '../conversation/log-read'
import type { PtySession } from '../types/pty'
import { carryHeldNotices, heldNoticesPath, readHeldNotices } from './claude-held-notices'
import { claudeContinuation } from './claude-journal'
import { noteLiveModelSwitch, peekModelSwitchNote, resetModelSwitchNoteCacheForTests } from './model-switch-note'

// `claude --resume` answers a transcript that does not end with an assistant's
// row by sending `No response requested.` in the model's name.

let home = ''
let settingsDir = ''
const context = { conversationId: 'c1', log: '' }
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const at = (n: number) => `2026-12-22T10:00:${String(n).padStart(2, '0')}.000Z`
const items = (...entries: JsonlEntry[]): LogItem[] => entries.map((entry, i) => ({ entry, offset: i, end: i + 1 }))
const said = (n: number, role: 'user' | 'assistant', text: string) =>
  ({
    type: role,
    uuid: id(n),
    timestamp: at(n),
    sessionId: 'codex-1',
    message: { role, content: role === 'user' ? text : [{ type: 'text', text }], model: 'gpt-5.4' },
  }) as unknown as JsonlEntry
const switched = (n: number, to: 'claude' | 'codex') =>
  buildSwitchEntry({
    from: { engine: to === 'claude' ? 'codex' : 'claude', model: null },
    to: { engine: to, model: null, label: to },
    sessionId: 'c1',
    uuid: id(n),
    timestamp: at(n),
  })

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-held-'))
  settingsDir = path.join(home, 'session')
  holder.dataDir = path.join(home, 'data')
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  resetModelSwitchNoteCacheForTests()
})
afterEach(() => {
  vi.unstubAllEnvs()
  fs.rmSync(home, { recursive: true, force: true })
})

async function joined(...entries: JsonlEntry[]) {
  const seeded = await claudeContinuation.seed!(
    { engine: 'claude', settingsDir, model: null },
    items(...entries),
    context,
  )
  if (seeded.kind !== 'seeded') throw new Error('not seeded')
  const target = { engine: 'claude' as const, nativeId: seeded.nativeId, settingsDir, model: null }
  const file = nativeTranscriptPath(target)!
  return {
    file,
    nativeId: seeded.nativeId,
    sync: (...more: JsonlEntry[]) => claudeContinuation.sync!(target, items(...more), context),
    rows: () => readLogEntries(file).map(({ entry }) => entry),
    held: () => readHeldNotices(file).map((n) => n.uuid),
    launched: () => {
      const session = { settingsDir, cliConversationId: seeded.nativeId } as unknown as PtySession
      carryHeldNotices(session, seeded.nativeId)
      return session
    },
  }
}

const compact = (n: number) =>
  ({
    type: 'system',
    subtype: 'compact_boundary',
    uuid: id(n),
    timestamp: at(n),
    compactMetadata: { contextExport: 'unavailable' },
  }) as JsonlEntry

it('never reads a repair cursor for an isolated opaque boundary', async () => {
  const chat = await joined(said(1, 'user', 'Q'), said(2, 'assistant', 'A'))
  fs.appendFileSync(chat.file, '{"type":"assistant"')
  const torn = fs.readFileSync(chat.file)
  await chat.sync(compact(3))
  expect(fs.readFileSync(chat.file)).toEqual(torn)
  expect(fs.existsSync(chat.file + '.bridge-sync.json')).toBe(false)
  expect(chat.held()).toEqual([id(3)])
})

it('keeps just the latest opaque state outside seeds and later transfers until accepted', async () => {
  const chat = await joined(compact(1), said(2, 'user', 'Q'), said(3, 'assistant', 'A'))
  expect(chat.held()).toEqual([id(1)])
  const more = [compact(4), compact(5), said(6, 'user', 'Q2'), said(7, 'assistant', 'A2')]
  await chat.sync(...more)
  await chat.sync(...more)
  expect(chat.rows().map((r) => r.uuid)).toEqual([2, 3, 6, 7].map(id))
  expect(chat.held()).toEqual([id(5)])
  const note = peekModelSwitchNote(chat.launched(), 'next')!
  expect(note.text).toContain(at(5))
  await chat.sync(compact(8))
  note.accepted()
  expect(chat.held()).toEqual([id(8)])
})

it('ends the transcript with the answer and holds the notice after it', async () => {
  const chat = await joined(said(1, 'user', 'Q'), said(2, 'assistant', 'A'), switched(3, 'claude'))
  expect(chat.rows().map((e) => e.uuid)).toEqual([id(1), id(2)])
  expect(chat.held()).toEqual([id(3)])
})

it('writes held notices in their place when other turns are delivered after them', async () => {
  const chat = await joined(said(1, 'user', 'Q'), said(2, 'assistant', 'A'), switched(3, 'claude'))
  const more = [switched(4, 'codex'), said(5, 'user', 'Q2'), said(6, 'assistant', 'A2'), switched(7, 'claude')]
  await chat.sync(...more)
  const expected = [1, 2, 3, 4, 5, 6].map(id)
  expect(chat.rows().map((e) => e.uuid)).toEqual(expected)
  expect(chat.rows().map((e) => e.parentUuid)).toEqual([null, ...expected.slice(0, -1)])
  expect(chat.rows().map((e) => e.isMeta ?? false)).toEqual([false, false, true, true, false, false])
  expect(chat.held()).toEqual([id(7)])
  // A delivery repeated after a crash adds nothing.
  await chat.sync(...more)
  expect(chat.rows()).toHaveLength(6)
  expect(chat.held()).toEqual([id(7)])
})

it('writes nothing twice when a crash left the old held notices after the transcript was written', async () => {
  const chat = await joined(said(1, 'user', 'Q'), said(2, 'assistant', 'A'), switched(3, 'claude'))
  const old = fs.readFileSync(heldNoticesPath(chat.file))
  const more = [switched(4, 'codex'), said(5, 'user', 'Q2'), said(6, 'assistant', 'A2'), switched(7, 'claude')]
  await chat.sync(...more)
  fs.writeFileSync(heldNoticesPath(chat.file), old)
  await chat.sync(...more)
  expect(chat.rows().map((e) => e.uuid)).toEqual([1, 2, 3, 4, 5, 6].map(id))
  expect(chat.held()).toEqual([id(7)])
})

it('gives the held notices to the first message that reaches the model, once', async () => {
  const chat = await joined(said(1, 'user', 'Q'), said(2, 'assistant', 'A'), switched(3, 'claude'))
  const refused = chat.launched()
  expect(peekModelSwitchNote(refused, '/status')).toBeNull()
  expect(peekModelSwitchNote(refused, 'hello')!.text).toContain('from ChatGPT to Claude')
  // Not accepted: a CLI started again still has it, before a later live switch.
  const session = chat.launched()
  noteLiveModelSwitch(session, 'LIVE')
  const note = peekModelSwitchNote(session, 'hello')!
  expect(note.text.indexOf('from ChatGPT to Claude')).toBeLessThan(note.text.indexOf('LIVE'))
  expect(note.text.match(/<bridge-context>/g)).toHaveLength(1)
  note.accepted()
  expect(peekModelSwitchNote(session, 'again')).toBeNull()
  expect(fs.existsSync(heldNoticesPath(chat.file))).toBe(false)
  expect(peekModelSwitchNote(chat.launched(), 'again')).toBeNull()
})

it('writes a session made of notices alone, and discards the held ones with it', async () => {
  const alone = await joined(switched(1, 'claude'))
  expect(alone.rows().map((e) => e.uuid)).toEqual([id(1)])
  expect(alone.held()).toEqual([])
  const chat = await joined(said(2, 'user', 'Q'), said(3, 'assistant', 'A'), switched(4, 'claude'))
  await claudeContinuation.discard!({ engine: 'claude', nativeId: chat.nativeId, settingsDir, model: null })
  expect(fs.existsSync(chat.file) || fs.existsSync(heldNoticesPath(chat.file))).toBe(false)
})
