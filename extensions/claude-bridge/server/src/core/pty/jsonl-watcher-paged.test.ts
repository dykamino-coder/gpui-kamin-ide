import { afterEach, expect, it } from 'vitest'
import { appendFile, mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JsonlWatcher } from './jsonl-watcher'
import { partsOf } from './jsonl-watcher.test-support'
import type { JsonlEntry, JsonlStatus } from '@kamin/bridge-contracts/jsonl-types'
import { fingerprintTranscript } from './jsonl-fingerprint'

const watchers: JsonlWatcher[] = []
const dirs: string[] = []
afterEach(async () => {
  for (const w of watchers.splice(0)) w.stop()
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true })
})
const line = (uuid: string) => `${JSON.stringify({ type: 'assistant', uuid, message: { content: uuid } })}\n`

it('cancels a paged replay blocked on transport when switching conversations', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'paged-switch-'))
  dirs.push(dir)
  const oldFile = join(dir, 'old.jsonl')
  const newFile = join(dir, 'new.jsonl')
  await writeFile(oldFile, line('old-tail'))
  const next = line('new-first') + line('new-tail')
  await writeFile(newFile, next)
  const entries: JsonlEntry[] = []
  const statuses: JsonlStatus[] = []
  let blocked = true
  let probes = 0
  const w = new JsonlWatcher(
    Date.now(),
    (rows) => {
      entries.push(...rows)
      return true
    },
    (s) => {
      statuses.push(s)
    },
  )
  watchers.push(w)
  partsOf(w).at.filePath = oldFile
  Object.assign(partsOf(w).output, {
    writable: () => {
      probes++
      return !blocked
    },
  })
  w.replayAll({ mode: 'paged' })
  await expect.poll(() => probes).toBeGreaterThan(0)
  partsOf(w).switchToFile(newFile, 'continued')
  blocked = false
  await expect.poll(() => statuses.some((s) => s.replayComplete && s.filePath === newFile)).toBe(true)
  expect(entries.map((r) => r.uuid)).toEqual(['new-first', 'new-tail'])
  expect(statuses.some((s) => s.replayComplete && s.filePath === oldFile)).toBe(false)
  expect(partsOf(w).at.lastOffset).toBe(Buffer.byteLength(next))
})

it('replaces a same-size rewritten transcript after reattach', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'paged-rewrite-'))
  dirs.push(dir)
  const file = join(dir, 'conv.jsonl')
  await writeFile(file, line('old-tail'))
  const entries: JsonlEntry[] = []
  const statuses: JsonlStatus[] = []
  const w = new JsonlWatcher(
    Date.now(),
    (rows) => {
      entries.push(...rows)
      return true
    },
    (s) => {
      statuses.push(s)
    },
  )
  watchers.push(w)
  Object.assign(partsOf(w).at, { filePath: file })
  w.replayAll({ mode: 'paged' })
  await expect.poll(() => entries.at(-1)?.uuid).toBe('old-tail')
  const previous = await stat(file)
  await writeFile(file, line('new-tail'))
  await utimes(file, previous.atime, new Date(previous.mtimeMs + 2000))
  await partsOf(w).tail.check()
  await expect.poll(() => entries.at(-1)?.uuid).toBe('new-tail')
  expect(statuses.some((s) => s.compacted)).toBe(true)
})

// Claude 2.1.354 sets the transcript's time on each resume and `/clear`; the chat
// went blank and filled again with the same rows, twice for one `/clear`.
it('does not replay a chat whose file only had its time set', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'paged-touch-'))
  dirs.push(dir)
  const file = join(dir, 'conv.jsonl')
  await writeFile(file, line('first') + line('last'))
  const entries: JsonlEntry[] = []
  const statuses: JsonlStatus[] = []
  const w = new JsonlWatcher(
    Date.now(),
    (rows) => {
      entries.push(...rows)
      return true
    },
    (s) => {
      statuses.push(s)
    },
  )
  watchers.push(w)
  Object.assign(partsOf(w).at, { filePath: file })
  const check = () => partsOf(w).tail.check()
  const touch = async (ms: number) => utimes(file, new Date(ms), new Date(ms))
  w.replayAll({ mode: 'paged' })
  await expect.poll(() => entries.map((e) => e.uuid)).toEqual(['first', 'last'])
  await expect.poll(() => statuses.some((s) => s.replayComplete)).toBe(true)
  await touch(Date.now() + 2000)
  await check()
  // A client that holds the whole chat gets no rows, and the touch still adds none.
  const end = w.historyEnd()!
  const last = entries.at(-1) as JsonlEntry & { _pos: number }
  w.replayAll({ mode: 'paged', cursor: { ...end, lastPos: last._pos, lastUuid: 'last' } })
  await expect.poll(() => statuses.filter((s) => s.replayComplete).length).toBe(2)
  await touch(Date.now() + 4000)
  await check()
  await appendFile(file, line('next'))
  await check()
  await expect.poll(() => entries.map((e) => e.uuid)).toEqual(['first', 'last', 'next'])
  expect(statuses.some((s) => s.compacted)).toBe(false)
})

it('reattaches by verified offset, retains the tail and reads records arriving during replay exactly once', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'paged-reattach-'))
  dirs.push(dir)
  const file = join(dir, 'conv.jsonl')
  const prefix = Array.from({ length: 6000 }, (_, i) => line(`row-${i}`)).join('')
  await writeFile(file, prefix)
  const fp = await fingerprintTranscript(file)
  const statuses: JsonlStatus[] = []
  const entries: JsonlEntry[] = []
  let growing: Promise<void> | undefined
  const w = new JsonlWatcher(
    Date.now(),
    (rows) => {
      entries.push(...rows)
      growing ??= appendFile(file, line('arrived-during-replay'))
      return true
    },
    (s) => {
      statuses.push(s)
    },
  )
  watchers.push(w)
  partsOf(w).at.filePath = file
  w.replayAll({ mode: 'paged' })
  await expect.poll(() => statuses.some((s) => s.replayComplete)).toBe(true)
  expect(entries.slice(0, 200).at(-1)?.uuid).toBe('row-5999')
  expect(entries.every((r) => !r.uuid?.startsWith('row-0'))).toBe(true)
  await growing
  await partsOf(w).tail.check()
  // fs.watch can already own the read; a concurrent manual check returns
  // immediately. Wait for its observable delivery before reconnecting.
  await expect.poll(() => entries.filter((r) => r.uuid === 'arrived-during-replay')).toHaveLength(1)
  // Warm reconnect: only the delta after the persisted complete-line cursor.
  entries.length = 0
  statuses.length = 0
  w.replayAll({
    mode: 'paged',
    cursor: {
      head: fp!.head,
      pos: Buffer.byteLength(prefix),
      lastUuid: 'row-5999',
      lastPos: Buffer.byteLength(prefix) - Buffer.byteLength(line('row-5999')),
    },
  })
  await expect.poll(() => statuses.some((s) => s.replayComplete)).toBe(true)
  expect(entries.map((r) => r.uuid)).toEqual(['arrived-during-replay'])
})

it('opens none of 300 subagent transcripts until selected and bounds the selected replay', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'paged-subagents-'))
  dirs.push(dir)
  const file = join(dir, 'conv.jsonl')
  await writeFile(file, line('main'))
  const agentsDir = join(dir, 'conv', 'subagents')
  await mkdir(agentsDir, { recursive: true })
  const transcript = Array.from(
    { length: 450 },
    (_, i) => `${JSON.stringify({ type: 'assistant', uuid: `agent-${i}`, message: { content: 'x'.repeat(3900) } })}\n`,
  ).join('')
  for (let i = 0; i < 300; i++) await writeFile(join(agentsDir, `agent-${i}.jsonl`), transcript)
  const deliveries: Array<{ id?: string; rows: JsonlEntry[] }> = []
  const statuses: JsonlStatus[] = []
  const w = new JsonlWatcher(
    Date.now(),
    () => true,
    (s) => {
      statuses.push(s)
    },
    undefined,
    undefined,
    undefined,
    (_name, rows, id) => {
      deliveries.push({ id, rows })
      return true
    },
    undefined,
    undefined,
    undefined,
    { mode: 'paged' },
  )
  watchers.push(w)
  Object.assign(partsOf(w).at, { filePath: file, slugDir: dir })
  await w.scanSubagents()
  expect(deliveries).toHaveLength(0)
  expect(partsOf(w).subagents.watchers.size).toBe(0)
  w.selectSubagent('12')
  await expect.poll(() => deliveries.length).toBeGreaterThan(0)
  expect(deliveries.every((d) => d.id === 'agent-12')).toBe(true)
  expect(deliveries.flatMap((d) => d.rows).length).toBeLessThanOrEqual(200)
  expect(deliveries.flatMap((d) => d.rows).at(-1)?.uuid).toBe('agent-449')
  const delivered = deliveries.length
  w.selectSubagent('agent-12')
  expect(deliveries).toHaveLength(delivered)
  w.selectSubagent(null)
  expect(partsOf(w).subagents.watchers.size).toBe(0)
}, 30_000)

it('says where its newest page starts, also when no row of the chat is in it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'paged-start-'))
  dirs.push(dir)
  const file = join(dir, 'conv.jsonl')
  const own = `${JSON.stringify({ type: 'cost-state' })}\n`
  const chat = Array.from({ length: 300 }, (_, i) => line(`m${i}`))
  await writeFile(file, chat.join(''))
  const entries: (JsonlEntry & { _pos?: number; _since?: number })[] = []
  const done: JsonlStatus[] = []
  const w = new JsonlWatcher(
    Date.now(),
    (rows) => {
      entries.push(...rows)
      return true
    },
    (s) => {
      if (s.replayComplete) done.push(s)
    },
  )
  watchers.push(w)
  Object.assign(partsOf(w).at, { filePath: file })
  w.replayAll({ mode: 'paged' })
  await expect.poll(() => done.length).toBe(1)
  expect(entries[0]).toMatchObject({ uuid: 'm100', _since: entries[0]!._pos })
  expect(entries.filter((row) => row._since !== undefined)).toHaveLength(1)

  entries.length = 0
  await appendFile(file, own.repeat(250))
  const start = Buffer.byteLength(chat.join('') + own.repeat(50))
  w.replayAll({ mode: 'paged' })
  await expect.poll(() => done.length).toBe(2)
  await appendFile(file, line('next') + line('last'))
  await expect.poll(() => entries.at(-1)?.uuid).toBe('last')
  expect(entries.find((row) => row.uuid === 'next')?._since).toBe(start)
  expect(entries.at(-1)?._since).toBeUndefined()
})
