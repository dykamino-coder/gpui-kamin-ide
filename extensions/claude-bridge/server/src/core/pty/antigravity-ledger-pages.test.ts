import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { StepLedger } from './antigravity-step-ledger'

let root: string
let file: string
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-steps-'))
  file = path.join(root, 'history.steps')
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true })
})

function populate(ledger: StepLedger, from: number, to: number) {
  for (let i = from; i < to; i++) {
    const index = i === 255 ? 256 : i === 256 ? 255 : i
    ledger.set(index, { digest: String(index), parent: 'a'.repeat(64) })
  }
}

it('keeps page reads bounded after parallel results cross a page boundary', () => {
  const first = StepLedger.fresh(file)
  populate(first, 0, 6000)
  first.flush()
  const ledger = StepLedger.load(file)
  const read = vi.spyOn(fs, 'readSync')
  const actual = Array.from({ length: 512 }, (_, index) => ledger.get(index)?.digest)
  expect(actual).toEqual(Array.from({ length: 512 }, (_, index) => String(index)))
  expect(read.mock.calls.length).toBeLessThanOrEqual(4)
  expect(ledger.resident).toBeLessThanOrEqual(1536)
})

it('does not read its own freshly encoded file back on a new projection', () => {
  const ledger = StepLedger.fresh(file)
  populate(ledger, 0, 6000)
  const read = vi.spyOn(fs, 'readSync')
  ledger.flush()
  expect(read).not.toHaveBeenCalled()
  expect(ledger.get(3)?.digest).toBe('3')
})

it('keeps the previous disk index and pending edits if publishing a rewind fails', () => {
  const ledger = StepLedger.fresh(file)
  populate(ledger, 0, 6000)
  ledger.flush()
  ledger.dropFrom(3000)
  ledger.set(3000, { digest: 'new' })
  vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
    throw new Error('rename failed')
  })
  expect(() => ledger.flush()).toThrow('rename failed')
  expect(StepLedger.load(file).get(3000)?.digest).toBe('3000')
  expect(ledger.get(1)?.digest).toBe('1')
  expect(ledger.get(3000)?.digest).toBe('new')
  ledger.flush()
  expect(StepLedger.load(file).get(3000)?.digest).toBe('new')
})

it('matches the last row of sparse and interleaved pages with UTF-8 parent IDs', () => {
  const ledger = StepLedger.fresh(file)
  const expected = new Map<number, string>()
  for (let batch = 0; batch < 7; batch++) {
    for (let i = 0; i < 380; i++) {
      const key = ((batch * 371 + (i ^ 1)) % 2401) * 13
      const digest = String(batch * 380 + i)
      ledger.set(key, { digest, parent: 'ответ' })
      expected.set(key, digest)
    }
    ledger.flush()
  }
  for (const reader of [ledger, StepLedger.load(file)]) {
    for (let i = 0; i < 2401; i += 7) {
      expect(reader.get(i * 13)?.digest).toBe(expected.get(i * 13))
      expect(reader.get(i * 13 + 1)).toBeUndefined()
    }
    expect(reader.resident).toBeLessThanOrEqual(1536)
  }
})

it('finds the latest value across overlapping pages, appends and a rewind', () => {
  const ledger = StepLedger.fresh(file)
  populate(ledger, 0, 1500)
  ledger.flush()
  expect(ledger.get(1)?.digest).toBe('1')
  ledger.set(1, { digest: 'replacement', parent: null })
  populate(ledger, 1500, 4000)
  ledger.flush()
  for (const reader of [ledger, StepLedger.load(file)]) {
    expect(reader.get(1)).toEqual({ digest: 'replacement', parent: null })
    expect(reader.get(2)?.digest).toBe('2')
    expect(reader.get(256)?.digest).toBe('256')
  }
  ledger.dropFrom(2000)
  ledger.set(2000, { digest: 'fork' })
  ledger.flush()
  expect(ledger.get(1)?.digest).toBe('replacement')
  expect(ledger.get(2000)).toEqual({ digest: 'fork' })
  expect(ledger.get(2001)).toBeUndefined()
  expect([...ledger.records()]).toEqual([...StepLedger.load(file).records()])
})

it('lists no step a rewind dropped, also before it reaches the disk', () => {
  const ledger = StepLedger.fresh(file)
  populate(ledger, 0, 4)
  ledger.flush()
  ledger.dropFrom(2)
  ledger.set(2, { digest: 'fork' })
  const digests = () => Array.from(ledger.records(), ([index, record]) => [index, record.digest])
  const expected = [
    [0, '0'],
    [1, '1'],
    [2, 'fork'],
  ]
  expect(digests()).toEqual(expected)
  ledger.flush()
  expect(digests()).toEqual(expected)
})
