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

const id = 'archive-race'
const record = (n: number) => JSON.stringify({ type: 'user', uuid: 'u' + n }) + '\n'
let live: string
let tip: string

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
  vi.spyOn(fsp, 'copyFile').mockRejectedValueOnce(new Error('disk full'))
  expect(await archiveTranscript(live, id)).toBe(false)
  expect(fs.readFileSync(tip, 'utf8')).toBe(record(1))
  expect(readArchiveMeta(id)).toEqual(meta)
  expect(archivedVersions(id)).toHaveLength(0)
})

it('never publishes a torn copy when the source changes during copying', async () => {
  vi.spyOn(fsp, 'copyFile').mockImplementationOnce(async (_, tmp) => {
    fs.appendFileSync(live, '{"type":')
    fs.copyFileSync(live, tmp)
  })
  expect(await archiveTranscript(live, id)).toBe(false)
  expect(fs.readFileSync(tip, 'utf8')).toBe(record(1))
  expect(fs.readdirSync(path.dirname(tip)).filter((f) => f.endsWith('.tmp'))).toEqual([])
})

it('publishes overlapping generations in order, without a gap in the restore path', async () => {
  const second = path.join(state.root, 'next.jsonl')
  fs.writeFileSync(second, record(3))
  const copy = fsp.copyFile
  const visible: string[] = []
  vi.spyOn(fsp, 'copyFile').mockImplementation(async (src, dest, mode) => {
    if (src === live || src === second) visible.push(fs.existsSync(tip) ? fs.readFileSync(tip, 'utf8') : '')
    await copy(src, dest, mode)
  })
  expect(await Promise.all([archiveTranscript(live, id), archiveTranscript(second, id)])).toEqual([true, true])
  expect(visible).toEqual([record(1), record(2)])
  expect(fs.readFileSync(tip, 'utf8')).toBe(record(3))
  expect(archivedVersions(id).map((file) => fs.readFileSync(file, 'utf8'))).toEqual([record(1), record(2)])
})
