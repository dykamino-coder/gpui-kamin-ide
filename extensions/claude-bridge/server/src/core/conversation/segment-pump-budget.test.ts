import { testDirectorySync } from '../../../test-support/test-directory.mts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SegmentPump, skippedLinesPath } from './segment-pump'
import { UnifiedLog } from './unified-log'

vi.mock('../logging', () => ({
  warnLog: vi.fn(),
  infoLog: vi.fn(),
  debugLog: vi.fn(),
  errorLog: vi.fn(),
}))

const roots: string[] = []
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  UnifiedLog.resetForTests()
  for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true })
})

function tmp(): string {
  const r = testDirectorySync(path.join(os.tmpdir(), 'bridge-pump-budget-'))
  roots.push(r)
  return r
}
const line = (uuid: string) =>
  JSON.stringify({ type: 'user', uuid, parentUuid: null, message: { role: 'user', content: uuid } }) + '\n'
const uuids = (file: string) =>
  fs.existsSync(file)
    ? fs
        .readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => (JSON.parse(l) as { uuid: string }).uuid)
    : []
const setMtime = (file: string, ms: number) => fs.utimesSync(file, new Date(ms), new Date(ms))

describe('segment pump catch-up is bounded per pass (audit H09)', () => {
  it('copies a backlog over several ticks within the pass budget, in order, before the successor', () => {
    vi.useFakeTimers()
    const root = tmp()
    const native = path.join(root, 'native')
    fs.mkdirSync(native)
    const t = Date.now() - 60_000
    const a = path.join(native, 'A.jsonl')
    const b = path.join(native, 'B.jsonl')
    const backlog = Array.from({ length: 12 }, (_, i) => `a${i}`)
    fs.writeFileSync(a, backlog.map(line).join(''))
    fs.writeFileSync(b, line('b1'))
    setMtime(a, t)
    setMtime(b, t + 1_000)
    const passBytes = Buffer.byteLength(line('a0')) * 3
    const read = vi.spyOn(fs, 'readSync')
    const log = new UnifiedLog(path.join(root, 'out', 'L.jsonl'))
    const pump = new SegmentPump({ dir: native, log, from: { file: null, pos: 0 }, since: 0, passBytes })
    pump.start()
    const first = uuids(log.file)
    expect(first.length).toBeGreaterThan(0)
    expect(first.length).toBeLessThanOrEqual(3)
    // A pass reads its window to find a line end, then to copy, then the
    // anchor line: a small multiple of the budget, not the backlog.
    const bytesRead = read.mock.calls.reduce((sum, call) => sum + Number((call as unknown[])[3] ?? 0), 0)
    expect(bytesRead).toBeLessThanOrEqual(passBytes * 3)
    expect(first).not.toContain('b1')
    vi.advanceTimersByTime(10 * 20)
    pump.stop()
    expect(uuids(log.file)).toEqual([...backlog, 'b1'])
  })

  it('stop() drains the whole remaining tail regardless of the pass budget', () => {
    const root = tmp()
    const a = path.join(root, 'A.jsonl')
    const backlog = Array.from({ length: 8 }, (_, i) => `a${i}`)
    fs.writeFileSync(a, backlog.map(line).join(''))
    const log = new UnifiedLog(path.join(root, 'out', 'L.jsonl'))
    const pump = new SegmentPump({
      dir: root,
      log,
      from: { file: a, pos: 0 },
      since: 0,
      passBytes: Buffer.byteLength(line('a0')),
    })
    pump.stop()
    expect(uuids(log.file)).toEqual(backlog)
  })

  it('skips a line longer than the line limit without buffering it, and keeps reading', () => {
    const root = tmp()
    const a = path.join(root, 'A.jsonl')
    const huge = JSON.stringify({ type: 'user', uuid: 'huge', pad: 'x'.repeat(8_000) }) + '\n'
    fs.writeFileSync(a, line('a1') + huge + line('a2'))
    const log = new UnifiedLog(path.join(root, 'out', 'L.jsonl'))
    const corrupt = vi.fn()
    const pump = new SegmentPump({
      dir: root,
      log,
      from: { file: a, pos: 0 },
      since: 0,
      passBytes: 512,
      maxLineBytes: 1_024,
      onCorruptLine: corrupt,
    })
    pump.stop()
    expect(uuids(log.file)).toEqual(['a1', 'a2'])
    const from = Buffer.byteLength(line('a1'))
    expect(corrupt).toHaveBeenCalledWith(
      expect.objectContaining({
        file: a,
        from,
        to: from + Buffer.byteLength(huge),
        reason: expect.stringMatching(/exceeds/),
      }),
    )
  })
})

describe('segment pump keeps an unreadable record before moving past it (audit H10)', () => {
  it('owns corrupt prefixes across read-buffer reuse and bounds oversized concatenation', () => {
    const root = tmp()
    const a = path.join(root, 'A.jsonl')
    const bad = '{broken at the beginning}\n'
    const huge = 'x'.repeat(256 * 1024) + '\n'
    fs.writeFileSync(a, bad + huge + line('after'))
    const log = new UnifiedLog(path.join(root, 'out', 'L.jsonl'))
    const concat = vi.spyOn(Buffer, 'concat')
    const pump = new SegmentPump({
      dir: root,
      log,
      from: { file: a, pos: 0 },
      since: 0,
      maxLineBytes: 128 * 1024,
    })
    pump.flush()
    const records = fs
      .readFileSync(skippedLinesPath(log.file), 'utf8')
      .trim()
      .split('\n')
      .map((row) => JSON.parse(row))
    expect(records).toHaveLength(2)
    expect(records[0].raw).toBe(bad.trimEnd())
    expect(records[1].raw).toBe(huge.slice(0, 64 * 1024))
    expect(records[1].truncated).toBe(true)
    expect(uuids(log.file)).toEqual(['after'])
    expect(Math.max(...concat.mock.results.map(({ value }) => (value as Buffer).length))).toBeLessThanOrEqual(64 * 1024)
  })

  it('stores the range, the reason and the raw bytes before the position advances', () => {
    const root = tmp()
    const a = path.join(root, 'A.jsonl')
    const bad = '{"uuid":"broken",\n'
    fs.writeFileSync(a, line('a1') + bad + line('a2'))
    const log = new UnifiedLog(path.join(root, 'out', 'L.jsonl'))
    const pump = new SegmentPump({ dir: root, log, from: { file: a, pos: 0 }, since: 0 })
    pump.flush()
    const kept = fs
      .readFileSync(skippedLinesPath(log.file), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { file: string; from: number; to: number; reason: string; raw: string })
    const from = Buffer.byteLength(line('a1'))
    expect(kept).toEqual([
      { file: a, from, to: from + Buffer.byteLength(bad), reason: expect.stringMatching(/JSON/i), raw: bad.trimEnd() },
    ])
    expect(pump.at.pos).toBe(fs.statSync(a).size)
  })

  it('does not advance past an unreadable record it could not keep', () => {
    const root = tmp()
    const a = path.join(root, 'A.jsonl')
    const bad = '{"uuid":"broken",\n'
    fs.writeFileSync(a, line('a1') + bad + line('a2'))
    const log = new UnifiedLog(path.join(root, 'out', 'L.jsonl'))
    // The quarantine path is taken by a directory: keeping the record fails.
    fs.mkdirSync(skippedLinesPath(log.file), { recursive: true })
    const pump = new SegmentPump({ dir: root, log, from: { file: a, pos: 0 }, since: 0 })
    expect(() => pump.flush()).toThrow()
    expect(pump.at.pos).toBeLessThanOrEqual(Buffer.byteLength(line('a1')))
  })
})
