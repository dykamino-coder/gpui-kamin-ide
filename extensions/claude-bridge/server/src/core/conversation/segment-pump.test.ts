import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { SegmentPump } from './segment-pump'
import { seedUnifiedLog } from './switched-log'
import { UnifiedLog } from './unified-log'

vi.mock('../logging', () => ({
  warnLog: vi.fn(),
  infoLog: vi.fn(),
  debugLog: vi.fn(),
  errorLog: vi.fn(),
}))
const logging = await import('../logging')

const roots: string[] = []
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  UnifiedLog.resetForTests()
  for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true })
})
beforeEach(() => vi.clearAllMocks())

function tmp(): string {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-pump-'))
  roots.push(r)
  return r
}
const entry = (uuid: string, parentUuid: string | null = null) =>
  ({ type: 'user', uuid, parentUuid, message: { role: 'user', content: uuid } }) as unknown as JsonlEntry
const line = (uuid: string) => JSON.stringify(entry(uuid)) + '\n'
const uuids = (file: string) =>
  fs.existsSync(file)
    ? fs
        .readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => (JSON.parse(l) as { uuid: string }).uuid)
    : []
const setMtime = (file: string, ms: number) => fs.utimesSync(file, new Date(ms), new Date(ms))

describe('segment pump faults (audit A1)', () => {
  it('keeps a disk error inside the pump, reports it once and recovers', () => {
    vi.useFakeTimers()
    const root = tmp()
    fs.writeFileSync(path.join(root, 'A.jsonl'), line('a1'))
    const log = new UnifiedLog(path.join(root, 'out', 'L.jsonl'))
    const append = vi.spyOn(log, 'append').mockImplementation(() => {
      throw Object.assign(new Error('EIO: i/o error, write'), { code: 'EIO' })
    })
    const pump = new SegmentPump({ dir: root, log, from: { file: null, pos: 0 }, since: 0 })
    expect(() => pump.start()).not.toThrow()
    expect(() => vi.advanceTimersByTime(2_000)).not.toThrow()
    const faults = vi.mocked(logging.warnLog).mock.calls.filter(([m]) => String(m).includes('copy failed'))
    expect(faults).toHaveLength(1)
    // Retries are spaced out, not every 10 ms.
    expect(append.mock.calls.length).toBeLessThan(20)
    append.mockRestore()
    vi.advanceTimersByTime(10_000)
    expect(uuids(log.file)).toEqual(['a1'])
    expect(vi.mocked(logging.infoLog).mock.calls.filter(([m]) => String(m).includes('recovered'))).toHaveLength(1)
    pump.stop()
  })

  it('finds the first journal on the next wakeup even when the directory timestamp is unchanged', () => {
    const root = tmp()
    const log = new UnifiedLog(path.join(tmp(), 'L.jsonl'))
    const time = Date.now() - 10_000
    setMtime(root, time)
    const pump = new SegmentPump({ dir: root, log, from: { file: null, pos: 0 }, since: 0, now: () => time })
    pump.flush(1024)
    fs.writeFileSync(path.join(root, 'first.jsonl'), line('first'))
    setMtime(root, time)
    pump.flush(1024)
    expect(uuids(log.file)).toEqual(['first'])
  })

  it('drains a rotated transcript at stop even when directory mtime did not change', () => {
    const root = tmp()
    const log = new UnifiedLog(path.join(tmp(), 'L.jsonl'))
    const first = path.join(root, 'A.jsonl')
    const second = path.join(root, 'B.jsonl')
    const time = Date.now() - 10000
    fs.writeFileSync(first, line('a'))
    setMtime(first, time)
    setMtime(root, time)
    const pump = new SegmentPump({ dir: root, log, from: { file: null, pos: 0 }, since: 0, now: () => time })
    pump.start()
    try {
      fs.writeFileSync(second, line('b'))
      setMtime(second, time + 1000)
      setMtime(root, time)
    } finally {
      pump.stop()
    }
    expect(uuids(log.file)).toEqual(['a', 'b'])
  })

  it('stop() reports a failing last copy instead of throwing', () => {
    const root = tmp()
    fs.writeFileSync(path.join(root, 'A.jsonl'), line('a1'))
    const log = new UnifiedLog(path.join(root, 'out', 'L.jsonl'))
    vi.spyOn(log, 'append').mockImplementation(() => {
      throw new Error('EIO')
    })
    const stopped = vi.fn()
    const pump = new SegmentPump({ dir: root, log, from: { file: null, pos: 0 }, since: 0, onStop: stopped })
    expect(() => pump.stop()).not.toThrow()
    expect(stopped).toHaveBeenCalledWith({ file: path.join(root, 'A.jsonl'), pos: 0 })
  })
})

describe('segment pump successors (audit A5)', () => {
  it('reads every rotated transcript between the current and the newest, in order', () => {
    const root = tmp()
    const native = path.join(root, 'native')
    fs.mkdirSync(native)
    const t = Date.now() - 60_000
    const a = path.join(native, 'A.jsonl')
    fs.writeFileSync(a, line('a1'))
    setMtime(a, t)
    setMtime(native, t)
    const log = new UnifiedLog(path.join(root, 'L.jsonl'))
    const pump = new SegmentPump({ dir: native, log, from: { file: null, pos: 0 }, since: 0 })
    pump.flush()
    // Two rotations while the pump was not running.
    const b = path.join(native, 'B.jsonl')
    const c = path.join(native, 'C.jsonl')
    fs.writeFileSync(b, line('b1'))
    fs.writeFileSync(c, line('c1'))
    setMtime(b, t + 1_000)
    setMtime(c, t + 2_000)
    setMtime(native, t)
    pump.flush()
    expect(uuids(log.file)).toEqual(['a1', 'b1', 'c1'])
    expect(pump.at.file).toBe(c)
  })

  it('does not lose a successor with the same mtime', () => {
    const root = tmp()
    const t = Date.now() - 60_000
    const a = path.join(root, 'A.jsonl')
    const b = path.join(root, 'B.jsonl')
    fs.writeFileSync(a, line('a1'))
    fs.writeFileSync(b, line('b1'))
    setMtime(a, t)
    setMtime(b, t)
    const log = new UnifiedLog(path.join(root, 'out', 'L.jsonl'))
    new SegmentPump({ dir: root, log, from: { file: a, pos: 0 }, since: 0 }).flush()
    expect(uuids(log.file)).toEqual(['a1', 'b1'])
  })
})

describe('segment pump unreadable lines (audit A6)', () => {
  it('reports a complete line that does not parse, with its byte range', () => {
    const root = tmp()
    const a = path.join(root, 'A.jsonl')
    const bad = '{"uuid":"broken",\n'
    fs.writeFileSync(a, line('a1') + bad + line('a2'))
    const log = new UnifiedLog(path.join(root, 'out', 'L.jsonl'))
    const corrupt = vi.fn()
    new SegmentPump({ dir: root, log, from: { file: null, pos: 0 }, since: 0, onCorruptLine: corrupt }).flush()
    expect(uuids(log.file)).toEqual(['a1', 'a2'])
    const from = Buffer.byteLength(line('a1'))
    expect(corrupt).toHaveBeenCalledWith({
      file: a,
      from,
      to: from + Buffer.byteLength(bad),
      reason: expect.any(String),
    })
    expect(vi.mocked(logging.warnLog).mock.calls.some(([m]) => String(m).includes('unreadable'))).toBe(true)
  })
})

describe('segment pump idle cost (audit C2)', () => {
  it('does not scan the directory or re-read the tail when nothing changed', () => {
    const root = tmp()
    const a = path.join(root, 'A.jsonl')
    // A long line still being written.
    fs.writeFileSync(a, line('a1') + '{"uuid":"a2","pad":"' + 'x'.repeat(200_000))
    // The log lives elsewhere: creating it must not change the watched directory.
    const log = new UnifiedLog(path.join(tmp(), 'L.jsonl'))
    // Timer-driven polling uses a finite budget.
    let clock = 0
    const pump = new SegmentPump({ dir: root, log, from: { file: null, pos: 0 }, since: 0, now: () => clock })
    pump.flush(1024 * 1024)
    expect(uuids(log.file)).toEqual(['a1'])
    const readdir = vi.spyOn(fs, 'readdirSync')
    const read = vi.spyOn(fs, 'readSync')
    for (let i = 0; i < 10; i++) {
      clock += 250
      pump.flush(1024 * 1024)
    }
    expect(readdir).not.toHaveBeenCalled()
    expect(read).not.toHaveBeenCalled()
    // The line grows: only the new bytes are read.
    fs.appendFileSync(a, 'y'.repeat(1_000))
    clock += 250
    pump.flush(1024 * 1024)
    const requested = read.mock.calls.reduce((n, c) => n + Number((c as unknown[])[3] ?? 0), 0)
    expect(requested).toBeLessThanOrEqual(64 * 1024)
    fs.appendFileSync(a, '"}\n')
    clock += 250
    pump.flush(1024 * 1024)
    expect(uuids(log.file)).toEqual(['a1', 'a2'])
    // A periodic reconciliation still looks for rotations.
    readdir.mockClear()
    clock += 10_000
    pump.flush(1024 * 1024)
    expect(readdir).toHaveBeenCalled()
  })
})

describe('first switch seed (audit A3)', () => {
  it('refuses a source it cannot read instead of writing an empty log', () => {
    const root = tmp()
    const source = path.join(root, 'unreadable.jsonl')
    fs.mkdirSync(source) // not ENOENT: the copy fails for another reason
    const file = path.join(root, 'out', 'L.jsonl')
    expect(() => seedUnifiedLog(file, source, path.join(root, 'none.jsonl'))).toThrow()
    expect(fs.existsSync(file)).toBe(false)
  })

  it('still starts an empty log for a chat with no transcript yet', () => {
    const root = tmp()
    const file = path.join(root, 'out', 'L.jsonl')
    expect(seedUnifiedLog(file, path.join(root, 'missing.jsonl'))).toEqual([])
    expect(fs.readFileSync(file, 'utf8')).toBe('')
  })
})
