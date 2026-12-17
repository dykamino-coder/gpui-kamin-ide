import { testDirectorySync } from '../../../test-support/test-directory.mts'
import 'reflect-metadata'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ root: '' }))
vi.mock('../stats/database/lifecycle', () => ({ getDataDir: () => state.root }))
vi.mock('../logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn() }))
import { archiveTranscript, archivedTranscriptPath, archivedVersions, readArchiveMeta } from './transcript-archive'
import { publishTranscript } from './archive-publication'

const id = 'archive-race'
const record = (n: number) => JSON.stringify({ type: 'user', uuid: 'u' + n }) + '\n'
let live: string
let tip: string

/** Runs `during` once the archive's copy has its source open and starts
 *  writing the staged file: anything it does to the source happens mid-copy. */
function onCopyStart(during: () => void) {
  const open = fsp.open
  return vi.spyOn(fsp, 'open').mockImplementation(async (file, flags, mode) => {
    if (flags === 'w' && String(file).endsWith('transcript.jsonl.tmp')) during()
    return open(file, flags, mode)
  })
}

beforeEach(async () => {
  state.root = testDirectorySync(path.join(os.tmpdir(), 'archive-publish-'))
  live = path.join(state.root, 'live.jsonl')
  tip = archivedTranscriptPath(id)!
  fs.writeFileSync(live, record(1))
  expect(await archiveTranscript(live, id)).toBe(true)
  fs.writeFileSync(live, record(2))
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(state.root, { recursive: true, force: true })
})

it('keeps the current transcript and metadata if staging fails', async () => {
  const meta = readArchiveMeta(id)
  const open = fsp.open
  vi.spyOn(fsp, 'open').mockImplementation(async (file, flags, mode) => {
    if (String(file).endsWith('.tmp')) throw new Error('disk full')
    return open(file, flags, mode)
  })
  expect(await archiveTranscript(live, id)).toBe(false)
  expect(fs.readFileSync(tip, 'utf8')).toBe(record(1))
  expect(readArchiveMeta(id)).toEqual(meta)
  expect(archivedVersions(id)).toHaveLength(0)
})

it('never publishes a torn copy when the source changes during copying', async () => {
  onCopyStart(() => fs.appendFileSync(live, '{"type":'))
  expect(await archiveTranscript(live, id)).toBe(false)
  expect(fs.readFileSync(tip, 'utf8')).toBe(record(1))
  expect(fs.readdirSync(path.dirname(tip)).filter((f) => f.endsWith('.tmp'))).toEqual([])
})

it('ends the copy when a repair shortens the source during it, and publishes nothing', async () => {
  // SLEEP-MODE-182: the restart's archive copied the transcript while the
  // resume repair truncated it; the copy never ended and held the archive lock.
  fs.writeFileSync(live, record(2) + record(3))
  onCopyStart(() => fs.truncateSync(live, record(2).length))
  expect(await archiveTranscript(live, id)).toBe(false)
  expect(fs.readFileSync(tip, 'utf8')).toBe(record(1))
  expect(fs.readdirSync(path.dirname(tip)).filter((f) => f.endsWith('.tmp'))).toEqual([])
  // The lock is free: the next archive of the repaired file goes through.
  vi.restoreAllMocks()
  expect(await archiveTranscript(live, id)).toBe(true)
  expect(fs.readFileSync(tip, 'utf8')).toBe(record(2))
})

it('settles when a large live transcript shrinks while its copy is running', async () => {
  // On Linux, fs.copyFile of a source truncated mid-copy loops forever (Node
  // 26.15, libuv 1.52.1): the real file system, no spies.
  const size = 64 * 1024 * 1024
  fs.writeFileSync(live, Buffer.alloc(size, 0x61))
  const before = fs.statSync(live)
  const target = path.join(state.root, 'big', 'transcript.jsonl')
  let watching = true
  const shrinkOnceCopying = () => {
    if (!watching) return
    if (fs.existsSync(target + '.tmp')) {
      fs.truncateSync(live, size / 2)
      watching = false
    } else setImmediate(shrinkOnceCopying)
  }
  setImmediate(shrinkOnceCopying)
  const meta = { slug: 'slug', bytes: size, archivedAt: new Date().toISOString() }
  const outcome = await Promise.race([
    publishTranscript(live, target, before, meta, undefined, async () => true),
    new Promise((resolve) => setTimeout(() => resolve('still copying'), 10_000)),
  ])
  watching = false
  expect(outcome).toBe(false)
  expect(fs.existsSync(target)).toBe(false)
}, 20_000)

it('publishes overlapping generations in order, without a gap in the restore path', async () => {
  const second = path.join(state.root, 'next.jsonl')
  fs.writeFileSync(second, record(3))
  const visible: string[] = []
  onCopyStart(() => visible.push(fs.existsSync(tip) ? fs.readFileSync(tip, 'utf8') : ''))
  expect(await Promise.all([archiveTranscript(live, id), archiveTranscript(second, id)])).toEqual([true, true])
  expect(visible).toEqual([record(1), record(2)])
  expect(fs.readFileSync(tip, 'utf8')).toBe(record(3))
  expect(archivedVersions(id).map((file) => fs.readFileSync(file, 'utf8'))).toEqual([record(1), record(2)])
})
