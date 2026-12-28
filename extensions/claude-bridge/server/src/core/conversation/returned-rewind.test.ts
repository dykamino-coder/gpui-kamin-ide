import 'reflect-metadata'
import { afterEach, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { recordUuid } from '../pty/claude-journal'
import { branchView } from '@kamin/bridge-client/transcript'
import { SegmentIndexBuilder } from '../pty/segment-index-builder'
import * as logging from '../logging'
import { SegmentPump } from './segment-pump'
import { abandonedRanges, activeRows } from './active-history'
import { readLogEntries } from './log-read'
import { unifiedLogPath } from './conversation-ref'
import { saveManifest } from './manifest'
import { slugDirOf, transcriptPathOf } from './native-paths'
import { startSegmentPump } from './running-segment'
import { UnifiedLog } from './unified-log'

const roots: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  UnifiedLog.resetForTests()
  for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const row = (role: 'user' | 'assistant', parentUuid: string | null, content: string) =>
  ({ type: role, uuid: randomUUID(), parentUuid, message: { role, content } }) as JsonlEntry

it.each(['claude', 'codex', 'antigravity'] as const)(
  'keeps a rewind to the first prompt on return to %s live and cold',
  (engine) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'returned-parent-'))
    roots.push(dir)
    const file = path.join(dir, 'log.jsonl')
    const log = UnifiedLog.of(file)
    const a = row('user', null, 'first')
    const b = row('assistant', a.uuid, 'first answer')
    log.append([a, b])
    const middle = engine === 'codex' ? 'claude' : 'codex'
    log.appendSwitchMarker({ engine: middle, model: null, label: middle }, 'chat')
    const c = row('user', null, 'other engine')
    const d = row('assistant', c.uuid, 'other reply')
    log.append([c, d])
    log.appendSwitchMarker({ engine, model: null, label: engine }, 'chat')
    // The returning journal continues from its own previous reply.
    const abandoned = row('user', b.uuid, 'rolled back')
    const reply = row('assistant', abandoned.uuid, 'removed answer')
    log.append([abandoned, reply])
    const live = new SegmentIndexBuilder()
    const add = (index: SegmentIndexBuilder, at = 0) => {
      for (const { entry, offset, end } of readLogEntries(file, at)) index.add(entry, offset, end)
    }
    add(live)
    const from = log.size()
    if (engine === 'codex') {
      UnifiedLog.resetForTests()
      const reopened = UnifiedLog.of(file)
      reopened.append([row('user', b.uuid, 'instead')])
    } else log.append([row('user', b.uuid, 'instead')])
    add(live, from)
    const cold = new SegmentIndexBuilder()
    add(cold)
    const rows = readLogEntries(file)
    expect(rows.at(-1)?.entry.parentUuid).toBe(b.uuid)
    const removed = rows.find((item) => item.entry.uuid === abandoned.uuid)!
    expect(live.build().left).toEqual([[removed.offset, from]])
    expect(cold.build().left).toEqual([[removed.offset, from]])
    expect(branchView(rows.map((item) => item.entry)).abandoned).toEqual(new Set([abandoned.uuid, reply.uuid]))
  },
)

it('leaves the dropped turn as soon as the CLI stores the rewind, also one made on another engine', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rewind-notice-'))
  roots.push(dir)
  const file = path.join(dir, 'log.jsonl')
  const log = UnifiedLog.of(file)
  const a = row('user', null, 'first')
  const b = row('assistant', a.uuid, 'first answer')
  const dropped = row('user', b.uuid, 'dropped')
  const reply = row('assistant', dropped.uuid, 'dropped answer')
  log.append([a, b, dropped, reply])
  const from = log.size()
  // Claude's own session holds the other engine's messages under projected names.
  log.append([
    {
      type: 'system',
      subtype: 'informational',
      uuid: randomUUID(),
      parentUuid: recordUuid(b.uuid),
      content: '',
      pluginRow: { name: 'kamin-bridge.rewind', data: { from: recordUuid(dropped.uuid) } },
    } as unknown as JsonlEntry,
  ])
  const rows = readLogEntries(file)
  expect(rows.at(-1)!.entry).toMatchObject({ parentUuid: b.uuid, pluginRow: { data: { from: dropped.uuid } } })
  const range = [rows.find(({ entry }) => entry.uuid === dropped.uuid)!.offset, from]
  expect(await abandonedRanges(file)).toEqual([range])
  const delivered = await Array.fromAsync(activeRows(file), ({ entry }) => entry.message?.content)
  expect(delivered.filter(Boolean)).toEqual(['first', 'first answer'])
})

it('maps a projected parent on return, after restart and when looking up a fork point', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'return-pump-'))
  const settingsDir = path.join(dir, 'native')
  const ref = { id: randomUUID(), dir }
  roots.push(dir, slugDirOf(dir), slugDirOf(settingsDir))
  fs.mkdirSync(slugDirOf(settingsDir), { recursive: true })
  const nativeId = randomUUID()
  const file = transcriptPathOf(settingsDir, nativeId)
  const shared = unifiedLogPath(ref)
  const journal = UnifiedLog.of(shared)
  // The transferred answer has a projected ID. The receiving journal
  // requires a UUID and leaves the final switch notice out of its chain.
  const question = row('user', null, 'previous question')
  const source = { ...row('assistant', question.uuid, 'before the switch'), uuid: 'msg_projected_answer' }
  const nativeParent = recordUuid(source.uuid)
  journal.append([question, source])
  const logStart = journal.size()
  journal.appendSwitchMarker({ engine: 'claude', model: null, label: 'model' }, ref.id)
  const original = row('user', nativeParent, 'discard me')
  const answer = row('assistant', original.uuid, 'answer')
  const duration = {
    type: 'system',
    subtype: 'turn_duration',
    uuid: randomUUID(),
    parentUuid: answer.uuid,
  } as JsonlEntry
  const send = (...rows: JsonlEntry[]) => fs.appendFileSync(file, rows.map((r) => JSON.stringify(r) + '\n').join(''))
  send(original, answer, duration)
  saveManifest({
    version: 1,
    ...ref,
    createdAt: new Date().toISOString(),
    active: 0,
    segments: [
      {
        engine: 'claude',
        nativeId,
        settingsDir,
        model: null,
        startedAt: new Date().toISOString(),
        logStart,
        pump: { file, pos: 0 },
      },
    ],
  })
  startSegmentPump(ref)!.stop()
  UnifiedLog.resetForTests()
  const replacement = row('user', nativeParent, 'replacement')
  const hook = { ...row('user', nativeParent, 'hook'), isMeta: true }
  send(hook, replacement)
  startSegmentPump(ref)!.stop()
  const rows = readLogEntries(shared).map((r) => r.entry)
  expect(rows.find((row) => row.uuid === original.uuid)?.parentUuid).toBe(source.uuid)
  expect(rows.at(-1)?.parentUuid).toBe(source.uuid)
  // Fork lookup uses the same UUID index as the pump.
  expect(UnifiedLog.of(shared).has(nativeParent)).toBe(true)
  expect(branchView(rows).abandoned).toEqual(new Set([original.uuid, answer.uuid, duration.uuid]))
  const log = UnifiedLog.of(shared)
  log.rollback(logStart)
  expect(log.has(nativeParent)).toBe(true)
  log.rollback(0)
  expect(log.has(nativeParent)).toBe(false)
})

it('keeps the second turn abandoned live and cold after two more turns and a missing parent', () => {
  const warn = vi.spyOn(logging, 'warnLog').mockImplementation(() => {})
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'missing-parent-'))
  roots.push(dir)
  const file = path.join(dir, 'log.jsonl')
  const log = UnifiedLog.of(file)
  const first = row('user', null, 'first')
  const answer = row('assistant', first.uuid, 'answer')
  const removed = row('user', answer.uuid, 'removed')
  const lostReply = row('assistant', removed.uuid, 'removed reply')
  const replacement = row('user', answer.uuid, 'replacement')
  const reply = row('assistant', replacement.uuid, 'replacement reply')
  const next = row('user', reply.uuid, 'next')
  const latest = row('assistant', next.uuid, 'latest')
  log.append([first, answer, removed, lostReply, replacement, reply, next, latest])
  const live = readLogEntries(file).map((item) => item.entry)
  const from = log.size()
  const missing = row('user', randomUUID(), 'orphan')
  log.append([missing])
  log.append([row('assistant', randomUUID(), 'another missing link')])
  live.push(...readLogEntries(file, from).map((item) => item.entry))
  UnifiedLog.resetForTests()
  const cold = readLogEntries(file).map((item) => item.entry)
  for (const rows of [live, cold]) {
    expect.soft(branchView(rows).abandoned).toEqual(new Set([removed.uuid, lostReply.uuid]))
    expect.soft(rows.at(-2)?.parentUuid).toBe(latest.uuid)
    expect.soft(rows.at(-1)?.parentUuid).toBe(missing.uuid)
  }
  expect(warn).toHaveBeenCalledTimes(1)
})

it('follows two skipped native links to a copied ancestor across a pump restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skipped-parent-'))
  roots.push(dir)
  const file = path.join(dir, 'native.jsonl')
  const shared = path.join(dir, 'shared', 'log.jsonl')
  const first = row('user', null, 'first')
  const answer = { ...row('assistant', first.uuid, 'answer'), uuid: 'msg_first' }
  const removed = row('user', recordUuid(answer.uuid), 'removed')
  const tail = row('assistant', removed.uuid, 'removed too')
  const skip = row('user', recordUuid(answer.uuid), 'x'.repeat(70000))
  const more = row('assistant', skip.uuid, 'y'.repeat(1000))
  const instead = row('user', more.uuid, 'replacement')
  const options = { dir, since: 0, maxLineBytes: 512 }
  fs.writeFileSync(file, [first, answer, removed, tail, skip, more].map((r) => JSON.stringify(r) + '\n').join(''))
  const pump = new SegmentPump({ ...options, log: UnifiedLog.of(shared), from: { file, pos: 0 } })
  pump.flush()
  UnifiedLog.resetForTests()
  fs.appendFileSync(file, JSON.stringify(instead) + '\n')
  new SegmentPump({ ...options, log: UnifiedLog.of(shared), from: pump.at }).flush()
  const rows = readLogEntries(shared).map((r) => r.entry)
  expect(rows).toHaveLength(5)
  expect(rows.at(-1)?.parentUuid).toBe(answer.uuid)
  expect(branchView(rows).abandoned).toEqual(new Set([removed.uuid, tail.uuid]))
})

it('finds the parent of an uncopied transfer note before the pump start', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prefix-parent-'))
  roots.push(dir)
  const file = path.join(dir, 'native.jsonl')
  const log = UnifiedLog.of(path.join(dir, 'shared', 'log.jsonl'))
  const first = row('user', null, 'first')
  const answer = row('assistant', first.uuid, 'answer')
  const removed = row('user', answer.uuid, 'removed')
  log.append([first, answer, removed])
  const note = { ...row('user', answer.uuid, 'note'), isMeta: true }
  const prompt = row('user', note.uuid, 'replacement')
  fs.writeFileSync(
    file,
    [first, answer, note, { data: 'x'.repeat(600000) }, removed].map((r) => JSON.stringify(r) + '\n').join(''),
  )
  const from = { file, pos: fs.statSync(file).size }
  fs.appendFileSync(file, JSON.stringify(prompt) + '\n')
  const pump = new SegmentPump({ dir, log, since: 0, from })
  let time = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => (time += 20))
  try {
    expect(pump.flush(4096)).toBe(false)
    expect(pump.at.pos).toBe(from.pos)
    expect(pump.flush(4096)).toBe(false)
    expect(pump.flush(4096)).toBe(true)
  } finally {
    clock.mockRestore()
  }
  const rows = readLogEntries(log.file).map((r) => r.entry)
  expect(rows.at(-1)?.parentUuid).toBe(answer.uuid)
  expect(branchView(rows).abandoned).toEqual(new Set([removed.uuid]))
})

it('recognizes a renamed fork row for ancestry and further forks after the index reopens', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fork-parent-'))
  roots.push(dir)
  const file = path.join(dir, 'shared.jsonl')
  const first = row('user', null, 'first')
  const answer = { ...row('assistant', first.uuid, 'answer'), bridgeForkUuid: randomUUID() }
  const removed = row('user', answer.uuid, 'removed')
  UnifiedLog.of(file).append([first, answer, removed])
  UnifiedLog.resetForTests()
  const log = UnifiedLog.of(file)
  log.append([row('user', answer.bridgeForkUuid, 'replacement')])
  expect(log.has(answer.bridgeForkUuid)).toBe(true)
  const rows = readLogEntries(file).map((r) => r.entry)
  expect(rows.at(-1)?.parentUuid).toBe(answer.uuid)
  expect(branchView(rows).abandoned).toEqual(new Set([removed.uuid]))
})
