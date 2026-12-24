import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { allRows, logRows, logRowsOutside } from './log-rows'
import { readLogEntries } from './unified-log'

const readLogOutside = (...range: Parameters<typeof logRowsOutside>) => allRows(logRowsOutside(...range))

const dirs: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
const file = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-integrity-'))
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
])('never acknowledges an invalid delivery range %s..%s as empty', async (from, to) => {
  const log = file()
  fs.writeFileSync(log, '{"uuid":"entry"}\n')
  await expect(readLogOutside(log, from!, to!, [])).rejects.toThrow()
  if (to !== undefined) expect(() => readLogEntries(log, from!, to)).toThrow()
})

it('validates excluded native ranges before skipping their bytes', async () => {
  const log = file()
  fs.writeFileSync(log, '{"uuid":"entry"}\n')
  await expect(readLogOutside(log, 0, 17, [{ from: 15, to: 2 }])).rejects.toThrow()
})

it('does not acknowledge a missing or corrupt complete journal as an empty delivery', async () => {
  const log = file()
  expect(() => readLogEntries(log)).toThrow()
  await expect(allRows(logRows(log))).rejects.toThrow()
  await expect(readLogOutside(log, 0, 0, [])).rejects.toThrow()
  fs.writeFileSync(log, '{broken}\n')
  expect(() => readLogEntries(log)).toThrow()
  await expect(allRows(logRows(log))).rejects.toThrow()
})

it('does not acknowledge a saved range after its journal was truncated', async () => {
  const log = file()
  fs.writeFileSync(log, '{"uuid":"a"}\n')
  const end = fs.statSync(log).size
  fs.truncateSync(log, 0)
  expect(() => readLogEntries(log, 0, end)).toThrow()
  await expect(readLogOutside(log, 0, end, [])).rejects.toThrow()
  await expect(readLogOutside(log, 0, end, [{ from: 0, to: end }])).rejects.toThrow()
})

it('reads through short reads and leaves an unfinished final line unacknowledged', async () => {
  const log = file()
  fs.writeFileSync(log, '{"uuid":"a"}\n{"uuid":"b"}\n{"torn":')
  const read = fs.readSync.bind(fs)
  vi.spyOn(fs, 'readSync').mockImplementation(((fd, buffer, offset, length, position) =>
    read(fd, buffer, offset, Math.min(length, 3), position)) as typeof fs.readSync)
  expect(readLogEntries(log).map((row) => row.entry.uuid)).toEqual(['a', 'b'])
  expect((await allRows(logRows(log))).map((row) => row.entry.uuid)).toEqual(['a', 'b'])
})

it('reads a quarter million entries without spreading them onto the call stack', async () => {
  const log = file()
  fs.writeFileSync(log, '{"uuid":"entry"}\n'.repeat(250_000))
  expect(await readLogOutside(log, 0, fs.statSync(log).size, [])).toHaveLength(250_000)
})
