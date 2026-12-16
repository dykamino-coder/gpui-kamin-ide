import { testDirectorySync } from '../../../test-support/test-directory.mts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { SegmentPump } from './segment-pump'
import { UnifiedLog } from './unified-log'

vi.mock('../logging', () => ({ warnLog: vi.fn(), infoLog: vi.fn() }))

const roots: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  UnifiedLog.resetForTests()
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

const line = (uuid: string) => JSON.stringify({ type: 'user', uuid, message: { role: 'user', content: uuid } }) + '\n'
function setup(count: number) {
  const dir = testDirectorySync(path.join(os.tmpdir(), 'bridge-rotations-'))
  roots.push(dir)
  const log = new UnifiedLog(path.join(dir, 'out', 'chat.jsonl'))
  const ids = Array.from({ length: count }, (_, i) => String(i).padStart(3, '0'))
  const time = new Date(1700000000000)
  for (const id of [...ids].reverse()) {
    const file = path.join(dir, id + '.jsonl')
    fs.writeFileSync(file, line(id))
    fs.utimesSync(file, time, time)
  }
  const pump = new SegmentPump({ dir, log, from: { file: null, pos: 0 }, since: 0, now: () => 0 })
  const copied = () =>
    fs
      .readFileSync(log.file, 'utf8')
      .trim()
      .split('\n')
      .map((row) => JSON.parse(row).uuid)
  return { dir, pump, ids, copied, first: path.join(dir, '000.jsonl') }
}

it('drains more than 64 rotations in order and lists the directory once', () => {
  const { dir, pump, ids, copied } = setup(137)
  const list = vi.spyOn(fs, 'readdirSync')
  pump.stop()
  expect(copied()).toEqual(ids)
  expect(list.mock.calls.filter(([file]) => file === dir)).toHaveLength(1)
})

it('limits timer work to 64 files and continues the very next pass without a clock change', () => {
  const { pump, ids, copied } = setup(137)
  for (const end of [64, 128, 137]) {
    pump.flush(1024 * 1024)
    expect(copied()).toEqual(ids.slice(0, end))
  }
})

it('does not rewind to an older file when the active transcript disappears', () => {
  const { pump, dir, copied } = setup(3)
  pump.flush()
  const current = pump.at.file!
  fs.unlinkSync(current)
  pump.flush()
  expect(pump.at.file).toBe(current)
  fs.writeFileSync(path.join(dir, 'next.jsonl'), line('next'))
  pump.flush()
  expect(copied()).toEqual(['000', '001', '002', 'next'])
})

it('retries a failed listing without waiting for a directory change', () => {
  const { pump, ids, copied } = setup(5)
  vi.spyOn(fs, 'readdirSync').mockImplementationOnce(() => {
    throw Object.assign(new Error('io error'), { code: 'EIO' })
  })
  expect(() => pump.flush(4096)).toThrow('io error')
  pump.flush(4096)
  expect(copied()).toEqual(ids)
})

it('recognizes a completed line replacing an unfinished line of exactly the same size', () => {
  const { pump, first, copied } = setup(1)
  fs.appendFileSync(first, line('new').trimEnd() + ' ')
  pump.flush()
  fs.writeFileSync(first, line('000') + line('new'))
  const time = new Date(1800000000000)
  fs.utimesSync(first, time, time)
  pump.flush()
  expect(copied()).toEqual(['000', 'new'])
})

it('rescans a shortened unfinished tail while retaining the committed prefix', () => {
  const { pump, first, copied } = setup(1)
  fs.appendFileSync(first, ' '.repeat(512))
  pump.flush()
  fs.writeFileSync(first, line('000') + line('new'))
  pump.flush()
  expect(copied()).toEqual(['000', 'new'])
})
