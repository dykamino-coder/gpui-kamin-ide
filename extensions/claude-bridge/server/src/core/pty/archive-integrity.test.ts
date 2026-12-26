//! Verify reuse of archived bytes and publication on filesystems without hard links.
import 'reflect-metadata'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, it, expect, vi } from 'vitest'
const state = vi.hoisted(() => ({ dir: '', opened: vi.fn() }))
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>()
  return {
    ...real,
    createReadStream: (...args: Parameters<typeof real.createReadStream>) => {
      state.opened(args[0])
      return real.createReadStream(...args)
    },
  }
})
vi.mock('../stats/database/lifecycle', () => ({ getDataDir: () => state.dir }))
vi.mock('../logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn() }))
import { archiveTranscript, archivedTranscriptPath, restoreArchivedTranscript } from './transcript-archive'
const id = 'kept'
const original = '{"type":"user","uuid":"u1"}\n'
let live: string, tip: string
beforeEach(async () => {
  state.dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tip-'))
  live = path.join(state.dir, 'slug', id + '.jsonl')
  await fs.mkdir(path.dirname(live))
  await fs.writeFile(live, original)
  expect(await archiveTranscript(live, id)).toBe(true)
  tip = archivedTranscriptPath(id)!
  state.opened.mockClear()
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(state.dir, { recursive: true, force: true })
})
it('never opens an unchanged copy for reading twice', async () => {
  const open = vi.spyOn(fs, 'open')
  expect(await archiveTranscript(live, id)).toBe(false)
  expect(state.opened).not.toHaveBeenCalledWith(tip)
  expect(open.mock.calls.some(([file]) => file === tip)).toBe(false)
  const later = new Date(Date.now() + 5000)
  await fs.utimes(tip, later, later)
  expect(await archiveTranscript(live, id)).toBe(false)
  expect(state.opened).toHaveBeenCalledWith(tip)
  state.opened.mockClear()
  expect(await archiveTranscript(live, id)).toBe(false)
  expect(state.opened).not.toHaveBeenCalledWith(tip)
})
it.each(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'ENOSYS'])('restores without links on %s', async (code) => {
  await fs.rm(live)
  vi.spyOn(fs, 'link').mockRejectedValue(Object.assign(new Error('unsupported'), { code }))
  const copy = vi.spyOn(fs, 'copyFile')
  expect(await restoreArchivedTranscript(state.dir, id)).toBe(live)
  expect(copy).toHaveBeenCalledWith(expect.any(String), live, fs.constants.COPYFILE_EXCL)
  expect(await fs.readFile(live, 'utf8')).toBe(original)
})
it('leaves a racing live transcript alone during fallback', async () => {
  await fs.rm(live)
  vi.spyOn(fs, 'link').mockImplementation(async () => {
    await fs.writeFile(live, 'concurrent')
    throw Object.assign(new Error('no links'), { code: 'EPERM' })
  })
  expect(await restoreArchivedTranscript(state.dir, id)).toBeNull()
  expect(await fs.readFile(live, 'utf8')).toBe('concurrent')
})
it('rejects a short fallback copy', async () => {
  await fs.rm(live)
  vi.spyOn(fs, 'link').mockRejectedValue(Object.assign(new Error('unsupported'), { code: 'EXDEV' }))
  vi.spyOn(fs, 'copyFile').mockImplementation(async () => {
    await fs.writeFile(live, 'short')
  })
  expect(await restoreArchivedTranscript(state.dir, id)).toBeNull()
  await expect(fs.stat(live)).rejects.toMatchObject({ code: 'ENOENT' })
})
