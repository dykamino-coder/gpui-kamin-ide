import 'reflect-metadata'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ root: '' }))
vi.mock('../stats/database/lifecycle', () => ({ getDataDir: () => state.root }))
vi.mock('../logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn() }))
import {
  archiveTranscript,
  archivedTranscriptPath,
  archivedVersions,
  readArchiveMeta,
  restoreArchivedTranscript,
} from './transcript-archive'
import { publishTranscript } from './archive-publication'

const id = 'archive-race'
const record = (n: number) => JSON.stringify({ type: 'user', uuid: 'u' + n }) + '\n'
const versions = () => archivedVersions(id).map((file) => zstdDecompressSync(fs.readFileSync(file)).toString())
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
  state.root = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-publish-'))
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

it('keeps the whole rows there were when the chat goes on during the copy', async () => {
  onCopyStart(() => fs.appendFileSync(live, '{"type":'))
  expect(await archiveTranscript(live, id)).toBe(true)
  expect(fs.readFileSync(tip, 'utf8')).toBe(record(2))
  expect(fs.readdirSync(path.dirname(tip)).filter((f) => f.endsWith('.tmp'))).toEqual([])
})

it('refuses a copy that is not how the rewritten source begins', async () => {
  fs.writeFileSync(live, record(2) + record(3))
  const { stat } = fsp
  vi.spyOn(fsp, 'stat').mockImplementation(async (file, options) => {
    // The copy is done: only now is the source written anew, longer.
    if (String(file) === live && fs.existsSync(tip + '.tmp')) fs.writeFileSync(live, record(7) + record(8) + record(9))
    return stat(file, options)
  })
  expect(await archiveTranscript(live, id)).toBe(false)
  expect(fs.readFileSync(tip, 'utf8')).toBe(record(1))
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
    publishTranscript(live, target, before, meta, undefined),
    new Promise((resolve) => setTimeout(() => resolve('still copying'), 10_000)),
  ])
  watching = false
  expect(outcome).toBe('refused')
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
  expect(versions()).toEqual([record(1), record(2)])
})

// From here on the archive holds record 2 and its sum; the chat goes on.
const grow = async () => {
  expect(await archiveTranscript(live, id)).toBe(true)
  fs.appendFileSync(live, record(3))
}
const whole = record(2) + record(3)
const metaFile = () => path.join(path.dirname(tip), 'meta.json')

it('writes only what a transcript grew by, into the kept copy', async () => {
  await grow()
  const before = fs.statSync(tip).ino
  const staged = onCopyStart(() => {})
  expect(await archiveTranscript(live, id)).toBe(true)
  expect(staged.mock.calls.some(([file]) => String(file).endsWith('transcript.jsonl.tmp'))).toBe(false)
  expect(fs.statSync(tip).ino).toBe(before)
  expect(fs.readFileSync(tip, 'utf8')).toBe(whole)
  expect(versions()).toEqual([record(1)])
})

it('replaces the copy when the middle was edited, though both ends and the growth look the same', async () => {
  // A repair relinks a parent in place: same length, far from either end.
  const filler = (text: string) =>
    record(1) + JSON.stringify({ text: 'a'.repeat(200_000) + text + 'a'.repeat(200_000) }) + '\n'
  fs.writeFileSync(live, filler('b') + record(2))
  expect(await archiveTranscript(live, id)).toBe(true)
  fs.writeFileSync(live, filler('c') + record(2) + record(3))
  expect(await archiveTranscript(live, id)).toBe(true)
  expect(fs.readFileSync(tip, 'utf8')).toBe(filler('c') + record(2) + record(3))
  expect(versions().at(-1)).toBe(filler('b') + record(2))
})

it('keeps no version of a transcript that was only touched', async () => {
  await grow()
  await archiveTranscript(live, id)
  const later = new Date(Date.now() + 5000)
  fs.utimesSync(live, later, later)
  await archiveTranscript(live, id)
  expect(readArchiveMeta(id)?.mtimeMs).toBe(fs.statSync(live).mtimeMs)
  expect(versions()).toEqual([record(1)])
  expect(await archiveTranscript(live, id)).toBe(false)
})

it('takes the append back when the transcript is rewritten during it', async () => {
  await grow()
  const meta = readArchiveMeta(id)
  const open = fsp.open
  vi.spyOn(fsp, 'open').mockImplementation(async (file, flags, mode) => {
    if (flags === 'r+') fs.writeFileSync(live, record(2))
    return open(file, flags, mode)
  })
  expect(await archiveTranscript(live, id)).toBe(false)
  expect(fs.readFileSync(tip, 'utf8')).toBe(record(2))
  expect(readArchiveMeta(id)).toEqual(meta)
})

it('restores the confirmed part after a crash in the middle of an append, and appends over the rest', async () => {
  await grow()
  fs.appendFileSync(tip, record(3).slice(0, 9)) // The crash: no metadata for it.
  const projects = path.join(state.root, 'projects')
  const restored = await restoreArchivedTranscript(projects, id)
  expect(fs.readFileSync(restored!, 'utf8')).toBe(record(2))
  expect(await archiveTranscript(live, id)).toBe(true)
  expect(fs.readFileSync(tip, 'utf8')).toBe(whole)
})

it('replaces a kept copy that was damaged or lost', async () => {
  await grow()
  fs.writeFileSync(tip, 'x'.repeat(record(2).length))
  expect(await archiveTranscript(live, id)).toBe(true)
  expect(fs.readFileSync(tip, 'utf8')).toBe(whole)
  fs.rmSync(tip)
  fs.appendFileSync(live, record(4))
  expect(await archiveTranscript(live, id)).toBe(true)
  expect(fs.readFileSync(tip, 'utf8')).toBe(whole + record(4))
})

it('goes on from an archive written before the sum was kept', async () => {
  await grow()
  const { sha256, ...old } = readArchiveMeta(id)!
  expect(sha256).toMatch(/^[0-9a-f]{64}$/)
  fs.writeFileSync(metaFile(), JSON.stringify(old))
  expect(await archiveTranscript(live, id)).toBe(true)
  expect(fs.readFileSync(tip, 'utf8')).toBe(whole)
  expect(versions()).toEqual([record(1)]) // It grew: no version.
  expect(readArchiveMeta(id)?.sha256).toMatch(/^[0-9a-f]{64}$/)
})

it.each(['short', 'edited', 'extra'])('only restores confirmed bytes from a %s archive', async (damage) => {
  fs.writeFileSync(live, record(1) + record(2))
  expect(await archiveTranscript(live, id)).toBe(true)
  fs.writeFileSync(tip, record(1) + (damage === 'short' ? '' : damage === 'edited' ? record(9) : record(2) + record(3)))
  fs.rmSync(live)
  const restored = await restoreArchivedTranscript(path.join(state.root, 'projects'), id)
  if (damage === 'extra') expect(fs.readFileSync(restored!, 'utf8')).toBe(record(1) + record(2))
  else expect(restored).toBeNull()
})

it.each([true, false])('heals a changed archive middle from live (growth %s)', async (growth) => {
  const body = (c: string) => record(1).repeat(3000) + c + record(2).repeat(3000)
  fs.writeFileSync(live, body(record(3)))
  expect(await archiveTranscript(live, id)).toBe(true)
  fs.writeFileSync(tip, body(record(4)))
  if (growth) fs.appendFileSync(live, record(5))
  expect(await archiveTranscript(live, id)).toBe(true)
  expect(fs.readFileSync(tip, 'utf8') === fs.readFileSync(live, 'utf8')).toBe(true)
})

it('checks length even without a legacy checksum', async () => {
  await grow()
  await archiveTranscript(live, id)
  fs.writeFileSync(metaFile(), JSON.stringify({ ...readArchiveMeta(id), sha256: undefined }))
  fs.writeFileSync(tip, record(2))
  const projects = path.join(state.root, 'projects')
  expect(await restoreArchivedTranscript(projects, id)).toBeNull()
  fs.writeFileSync(tip, whole)
  expect(fs.readFileSync((await restoreArchivedTranscript(projects, id))!, 'utf8')).toBe(whole)
})

it.each(['tip', 'meta'])('does not replace the archived generation after %s EIO', async (part) => {
  const fault = Object.assign(new Error('EIO'), { code: 'EIO' })
  const meta = readArchiveMeta(id)
  const stat = fsp.stat
  const read = fs.readFileSync
  if (part === 'tip')
    vi.spyOn(fsp, 'stat').mockImplementation(
      new Proxy(stat, {
        apply(target, self, args) {
          if (String(args[0]) === tip) return Promise.reject(fault)
          return Reflect.apply(target, self, args)
        },
      }),
    )
  else
    vi.spyOn(fs, 'readFileSync').mockImplementation(
      new Proxy(read, {
        apply(target, self, args) {
          if (String(args[0]) === path.join(path.dirname(tip), 'meta.json')) throw fault
          return Reflect.apply(target, self, args)
        },
      }),
    )
  expect(await archiveTranscript(live, id)).toBe(false)
  vi.restoreAllMocks()
  expect(fs.readFileSync(tip, 'utf8')).toBe(record(1))
  expect(readArchiveMeta(id)).toEqual(meta)
})
