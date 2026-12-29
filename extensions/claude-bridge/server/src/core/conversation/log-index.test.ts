import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { logIndexPath } from './log-index-store'
import { transcriptIdOf } from './native-paths'
import { SegmentPump } from './segment-pump'
import { UnifiedLog } from './unified-log'
import { readLogEntries } from './log-read'

let dir = ''
let file = ''
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'log-index-'))
  file = path.join(dir, 'chat.jsonl')
  UnifiedLog.resetForTests()
})
afterEach(() => {
  vi.restoreAllMocks()
  UnifiedLog.resetForTests()
  fs.rmSync(dir, { recursive: true, force: true })
})

const PAD = 'x'.repeat(8 * 1024)
const row = (uuid: string, pad = PAD): JsonlEntry =>
  ({
    type: 'assistant',
    uuid,
    parentUuid: null,
    message: { id: `m-${uuid}`, role: 'assistant', content: pad },
  }) as never
const lines = (rows: JsonlEntry[]) => rows.map((r) => JSON.stringify(r) + '\n').join('')
const many = (from: number, count: number) => Array.from({ length: count }, (_, i) => row(`r${from + i}`))
/** 5 MB: more than is read at once. */
const LONG = 640
const uuids = () => readLogEntries(file).map((item) => item.entry.uuid)
const restart = () => {
  UnifiedLog.resetForTests()
  return UnifiedLog.of(file)
}
/** Bytes of the log read while `work` runs. */
function bytesRead(work: () => void): number {
  let bytes = 0
  const read = fs.readSync
  const spy = vi.spyOn(fs, 'readSync').mockImplementation(((...args: Parameters<typeof fs.readSync>) => {
    const n = read(...args)
    bytes += n
    return n
  }) as typeof fs.readSync)
  work()
  spy.mockRestore()
  return bytes
}

describe('index of a unified log', () => {
  it('is kept between runs: a start reads the end of the log, not all of it', async () => {
    fs.writeFileSync(file, lines(many(0, LONG)))
    const log = await UnifiedLog.ready(file)
    log.append([row('r5'), row('new')])
    expect(uuids().slice(-2)).toEqual([`r${LONG - 1}`, 'new'])
    const read = bytesRead(() => {
      expect(restart().has('r3')).toBe(true)
      expect(UnifiedLog.of(file).has('unknown')).toBe(false)
      UnifiedLog.of(file).append([row('new'), row('newer')])
    })
    expect(uuids().slice(-2)).toEqual(['new', 'newer'])
    expect(read).toBeLessThan(2 * 1024 * 1024)
  })

  it('lets the server work while a long log is read, and holds the copy until then', async () => {
    fs.writeFileSync(file, lines(many(0, LONG)))
    const native = path.join(dir, 'native', 'n.jsonl')
    fs.mkdirSync(path.dirname(native))
    fs.writeFileSync(native, lines([row('r1'), row('a', ''), row('b', '')]))
    // Every look at the clock finds the turn used up, on a machine of any speed.
    let clock = performance.now()
    const now = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 100))
    const log = UnifiedLog.of(file)
    const pump = new SegmentPump({ dir: path.dirname(native), log, from: { file: native, pos: 0 }, since: 0 })
    expect([log.ready, log.ready]).toEqual([false, false])
    const marker = log.appendSwitchMarker({ engine: 'codex', model: null, label: 'x' }, 's')
    expect(log.ready).toBe(false)
    pump.start()
    expect(uuids().at(-1)).toBe(marker.uuid)
    let turns = 0
    while (!log.ready) {
      turns++
      await new Promise((resolve) => setImmediate(resolve))
    }
    expect(turns).toBeGreaterThan(1)
    now.mockRestore()
    await vi.waitFor(() => expect(uuids().slice(-3)).toEqual([marker.uuid, 'a', 'b']))
    pump.stop()
    expect(uuids()).toHaveLength(LONG + 3)
  })

  it('does not wait for ever for a log that ends in an unfinished line or cannot be read', async () => {
    fs.writeFileSync(file, lines(many(0, LONG)))
    const log = UnifiedLog.of(file)
    fs.appendFileSync(file, 'y'.repeat(3 * 1024 * 1024))
    await UnifiedLog.ready(file)
    expect(log.ready).toBe(true)
    UnifiedLog.invalidate(file)
    const other = UnifiedLog.of(file)
    const eio = vi.spyOn(fs, 'readSync').mockImplementation(() => {
      throw Object.assign(new Error('read failed'), { code: 'EIO' })
    })
    await expect(UnifiedLog.ready(file)).rejects.toThrow('read failed')
    expect(other.ready).toBe(true)
    expect(() => other.append([row('next')])).toThrow('read failed')
    eio.mockRestore()
    expect(other.has('r5')).toBe(true)
  })

  it('answers a caller that cannot wait, also while the long log is being read', async () => {
    fs.writeFileSync(file, lines(many(0, LONG)))
    const log = UnifiedLog.of(file)
    const ready = UnifiedLog.ready(file)
    expect(log.has(`r${LONG - 1}`)).toBe(true)
    log.append([row('r9'), row('new')])
    await ready
    expect(uuids()).toHaveLength(LONG + 1)
  })

  it('reads the rows an older version appended without the index', async () => {
    fs.writeFileSync(file, lines(many(0, LONG)))
    ;(await UnifiedLog.ready(file)).append([row('mine')])
    UnifiedLog.resetForTests()
    fs.appendFileSync(file, lines([row('older-1'), row('older-2')]))
    const log = UnifiedLog.of(file)
    log.append([row('older-1'), row('mine'), row('older-2'), row('next')])
    expect(uuids().slice(-4)).toEqual(['mine', 'older-1', 'older-2', 'next'])
  })

  it.each(['cut and written on', 'replaced'])('starts again when the log was %s without it', async (how) => {
    fs.writeFileSync(file, lines(many(0, LONG)))
    await UnifiedLog.ready(file)
    UnifiedLog.resetForTests()
    if (how === 'replaced') {
      fs.writeFileSync(`${file}.new`, lines(many(1000, LONG)))
      fs.renameSync(`${file}.new`, file)
    } else {
      const { offset } = readLogEntries(file)[500]!
      fs.truncateSync(file, offset)
      fs.appendFileSync(file, lines(many(1000, LONG)))
    }
    const log = UnifiedLog.of(file)
    expect(log.has('r600')).toBe(false)
    expect(log.has('r1003')).toBe(true)
  })

  it('forgets what a rollback removed, and keeps what the rest says', async () => {
    const recovery = {
      ...row('shown', 'Hello world'),
      message: { id: 'm', role: 'assistant', content: [{ type: 'text', text: 'Hello world' }] },
      bridgeRecovery: { shownText: 'Hello world' },
    } as unknown as JsonlEntry
    const chunk = (uuid: string, text: string) =>
      ({
        ...row(uuid),
        message: { id: 'm', role: 'assistant', content: [{ type: 'text', text }] },
      }) as never as JsonlEntry
    fs.writeFileSync(file, lines(many(0, LONG)))
    const log = await UnifiedLog.ready(file)
    log.append([recovery, chunk('c1', 'Hello')])
    const size = log.size()
    log.append([chunk('c2', ' world'), row('gone')])
    log.rollback(size)
    expect(log.has('gone')).toBe(false)
    expect(log.has('c1')).toBe(true)
    // Matched up to "Hello" again: the same chunk is subtracted, not repeated.
    for (const writer of [log, restart()]) {
      writer.append([chunk('c2', ' world')])
      const last = readLogEntries(file).at(-1)!.entry
      expect(last).toMatchObject({ uuid: 'c2', bridgeRecoveryMatched: 11, message: { content: [] } })
      writer.rollback(size)
    }
  })

  it.each(['left open', 'left open and damaged', 'not a database'])('survives an index that was %s', async (how) => {
    fs.writeFileSync(file, lines(many(0, LONG)))
    ;(await UnifiedLog.ready(file)).append([row('mine')])
    UnifiedLog.resetForTests()
    const index = logIndexPath(file)
    const db = new Database(index)
    db.prepare('UPDATE covered SET closed=0').run()
    if (how === 'left open and damaged') db.prepare("DELETE FROM ids WHERE uuid='r7'").run()
    db.close()
    if (how === 'not a database') fs.writeFileSync(index, 'x'.repeat(8192))
    const log = UnifiedLog.of(file)
    log.append([row('r7'), row('mine'), row('next')])
    expect(uuids()).toHaveLength(LONG + 2)
    expect(uuids().at(-1)).toBe('next')
  })

  it('leaves the index file to the process that has it', async () => {
    fs.writeFileSync(file, lines(many(0, LONG)))
    ;(await UnifiedLog.ready(file)).append([row('mine')])
    UnifiedLog.resetForTests()
    const other = new Database(logIndexPath(file))
    other.exec('BEGIN EXCLUSIVE')
    UnifiedLog.of(file).append([row('r7'), row('mine'), row('next')])
    other.exec('COMMIT')
    expect(other.prepare("SELECT count(*) FROM ids WHERE uuid IN ('r7','mine')").pluck().get()).toBe(2)
    other.close()
    expect(uuids()).toHaveLength(LONG + 2)
    restart().append([row('next'), row('last')])
    expect(uuids().slice(-2)).toEqual(['next', 'last'])
  })

  it('serves two writers of one log in turn', async () => {
    fs.writeFileSync(file, lines(many(0, LONG)))
    const [a, c] = [new UnifiedLog(file), new UnifiedLog(file)]
    for (let i = 0; i < 3; i++) {
      a.append([row(`w${i}`), row('r1')])
      c.append([row(`w${i}`), row(`v${i}`)])
    }
    expect(uuids().slice(-6)).toEqual(['w0', 'v0', 'w1', 'v1', 'w2', 'v2'])
  })

  it('works without an index file when none can be made', async () => {
    fs.writeFileSync(file, lines(many(0, LONG)))
    fs.mkdirSync(path.join(logIndexPath(file), 'in-the-way'), { recursive: true })
    const log = await UnifiedLog.ready(file)
    log.append([row('r7'), row('next')])
    expect(uuids()).toHaveLength(LONG + 1)
  })

  it('leaves a small log without a file, and makes one when it grows', () => {
    const log = UnifiedLog.of(file)
    log.append(many(0, 10))
    expect(fs.existsSync(logIndexPath(file))).toBe(false)
    log.append(many(10, 300))
    log.append([row('r3'), row('after')])
    expect(fs.existsSync(logIndexPath(file))).toBe(true)
    expect(uuids()).toHaveLength(311)
  })

  it('goes with the log, and is never taken for a conversation', async () => {
    fs.writeFileSync(file, lines(many(0, LONG)))
    const log = await UnifiedLog.ready(file)
    log.append([row('x')])
    const side = fs.readdirSync(dir).filter((name) => name !== 'chat.jsonl')
    expect(side.length).toBeGreaterThan(0)
    for (const name of side) {
      expect(transcriptIdOf(name)).toBeUndefined()
      expect(name.startsWith('chat.jsonl.')).toBe(true) // removed with the other traces of the chat
    }
    fs.rmSync(file)
    UnifiedLog.invalidate(file)
    expect(fs.readdirSync(dir)).toEqual([])
  })
})

it('never uses a failed stat as a rollback offset in append', () => {
  const log = UnifiedLog.of(file)
  log.append([row('before')], true)
  const before = fs.readFileSync(file)
  vi.spyOn(fs, 'statSync').mockImplementationOnce(() => {
    throw Object.assign(new Error('EIO'), { code: 'EIO' })
  })
  expect(() => log.append([row('after')], true)).toThrow('EIO')
  expect(fs.readFileSync(file)).toEqual(before)
})
