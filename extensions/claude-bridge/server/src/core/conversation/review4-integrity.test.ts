import { testDirectorySync } from '../../../test-support/test-directory.mts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { readLogEntries, readLogOutside } from './unified-log'

const dirs: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
const file = () => {
  const dir = testDirectorySync(path.join(os.tmpdir(), 'delivery-integrity-'))
  dirs.push(dir)
  return path.join(dir, 'log.jsonl')
}

it.each([
  [10, 0],
  [-1, 10],
  [NaN, 10],
  [0, NaN],
  [0, -1],
  [0, undefined],
])('never acknowledges an invalid delivery range %s..%s as empty', (from, to) => {
  const log = file()
  fs.writeFileSync(log, '{"uuid":"entry"}\n')
  expect(() => readLogOutside(log, from!, to!, [])).toThrow()
  if (to !== undefined) expect(() => readLogEntries(log, from!, to)).toThrow()
})

it('validates excluded native ranges before skipping their bytes', () => {
  const log = file()
  fs.writeFileSync(log, '{"uuid":"entry"}\n')
  expect(() => readLogOutside(log, 0, 17, [{ from: 15, to: 2 }])).toThrow()
})

it('does not acknowledge a missing or corrupt complete journal as an empty delivery', () => {
  const log = file()
  expect(() => readLogEntries(log)).toThrow()
  expect(() => readLogOutside(log, 0, 0, [])).toThrow()
  fs.writeFileSync(log, '{broken}\n')
  expect(() => readLogEntries(log)).toThrow()
})

it('does not acknowledge a saved range after its journal was truncated', () => {
  const log = file()
  fs.writeFileSync(log, '{"uuid":"a"}\n')
  const end = fs.statSync(log).size
  fs.truncateSync(log, 0)
  expect(() => readLogEntries(log, 0, end)).toThrow()
  expect(() => readLogOutside(log, 0, end, [])).toThrow()
  expect(() => readLogOutside(log, 0, end, [{ from: 0, to: end }])).toThrow()
})

it('reads through short reads and leaves an unfinished final line unacknowledged', () => {
  const log = file()
  fs.writeFileSync(log, '{"uuid":"a"}\n{"uuid":"b"}\n{"torn":')
  const read = fs.readSync.bind(fs)
  vi.spyOn(fs, 'readSync').mockImplementation(((fd, buffer, offset, length, position) =>
    read(fd, buffer, offset, Math.min(length, 3), position)) as typeof fs.readSync)
  expect(readLogEntries(log).map((row) => row.entry.uuid)).toEqual(['a', 'b'])
})

it('reads a quarter million entries without spreading them onto the call stack', () => {
  const log = file()
  fs.writeFileSync(log, '{"uuid":"entry"}\n'.repeat(250_000))
  expect(readLogOutside(log, 0, fs.statSync(log).size, [])).toHaveLength(250_000)
})
