import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { JournalFile } from './journal-file'

let dir: string
let file: string
const watch = { written: vi.fn(), over: new AbortController().signal, refused: vi.fn(), lost: vi.fn() }
beforeEach(() => {
  vi.useFakeTimers()
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-file-'))
  file = path.join(dir, 'chat', 't1.jsonl')
  watch.over = new AbortController().signal
  vi.clearAllMocks()
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  fs.rmSync(dir, { recursive: true, force: true })
})

const row = (n: number) => ({ uuid: `r${n}`, text: 'x'.repeat(100) })
const read = () =>
  fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => (JSON.parse(line) as { uuid: string }).uuid)

/** A full disk: takes the first `room` bytes of a write, then refuses. */
function fullDisk(room: number) {
  const real = fs.writeSync
  let left = room
  return vi.spyOn(fs, 'writeSync').mockImplementation(((fd: number, data: Buffer, at: number) => {
    if (!left) throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
    const taken = real(fd, data, at, left)
    left = 0
    return taken
  }) as never)
}

it('writes rows at once, creating the folder', () => {
  const journal = new JournalFile(file, watch)
  expect(journal.append([row(1), row(2)])).toBe(true)
  expect(read()).toEqual(['r1', 'r2'])
  expect(watch.refused).not.toHaveBeenCalled()
})

it('keeps refused rows in order and writes each once when the disk takes them again', async () => {
  const journal = new JournalFile(file, watch)
  journal.append([row(1)])
  // The first row of the batch and a half of the second fit.
  const disk = fullDisk(200)
  const second = journal.append([row(2), row(3)])
  const third = journal.append([row(4)])
  expect(read()).toEqual(['r1'])
  expect(journal.behind).toBe(true)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(read()).toEqual(['r1'])
  expect(watch.refused).toHaveBeenCalledOnce()
  expect(watch.written).toHaveBeenCalledOnce()

  disk.mockRestore()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(await Promise.all([second, third])).toEqual([true, true])
  expect(watch.written).toHaveBeenCalledTimes(3)
  expect(read()).toEqual(['r1', 'r2', 'r3', 'r4'])
  expect(journal.behind).toBe(false)
  expect(journal.append([row(5)])).toBe(true)
})

it('cuts a half-written row later when it cannot at once', async () => {
  const journal = new JournalFile(file, watch)
  journal.append([row(1)])
  const disk = fullDisk(200)
  const cut = vi.spyOn(fs, 'truncateSync').mockImplementationOnce(() => {
    throw new Error('EIO')
  })
  void journal.append([row(2), row(3)])
  disk.mockRestore()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(cut).toHaveBeenCalledTimes(2)
  expect(read()).toEqual(['r1', 'r2', 'r3'])
})

it('tries once more when the chat ends, and says what is lost', async () => {
  const over = new AbortController()
  const journal = new JournalFile(file, { ...watch, over: over.signal })
  const disk = fullDisk(0)
  const rows = journal.append([row(1), row(2)])
  over.abort()
  expect(await rows).toBe(false)
  expect(watch.lost).toHaveBeenCalledExactlyOnceWith(2)
  disk.mockRestore()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(read()).toEqual([])
})

it.each([
  ['a whole row', JSON.stringify(row(2)), ['r1', 'r2', 'r3']],
  ['a part of a row', JSON.stringify(row(2)).slice(0, 40), ['r1', 'r3']],
])('does not join a row to what a crash left without its end: %s', (_, tail, rows) => {
  fs.mkdirSync(path.dirname(file))
  fs.writeFileSync(file, `${JSON.stringify(row(1))}\n${tail}`)
  new JournalFile(file, watch).append([row(3)])
  expect(read()).toEqual(rows)
})

it('refuses a stalled child synchronously without reserving rows for later flush', async () => {
  const journal = new JournalFile(file, watch)
  const disk = fullDisk(0)
  for (let n = 0; n < 4; n++) {
    expect(journal.tryAppend([row(n)])).toBe(false)
  }
  disk.mockRestore()
  vi.spyOn(fs, 'writeSync').mockReturnValueOnce(0)
  expect(journal.tryAppend([row(4)])).toBe(false)
  expect(journal.behind).toBe(false)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(read()).toEqual([])
})
