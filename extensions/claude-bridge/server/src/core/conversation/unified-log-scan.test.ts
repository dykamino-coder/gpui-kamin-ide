import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import v8 from 'node:v8'
import vm from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { seedUnifiedLog } from './switched-log'
import { UnifiedLog } from './unified-log'
import { cutTornTail, lastUuidIn, readLogEntries, wholeLinesEnd } from './log-read'

let dir = ''
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unified-scan-'))
  UnifiedLog.resetForTests()
})
afterEach(() => {
  UnifiedLog.resetForTests() // Windows keeps the directory of an open index
  fs.rmSync(dir, { recursive: true, force: true })
})

const row = (uuid: string, extra: Record<string, unknown> = {}, pad = 0) =>
  JSON.stringify({ type: 'assistant', uuid, message: { content: 'ж'.repeat(pad) }, ...extra })

describe('unified log scans read in chunks', () => {
  it('requires the final journal to exist', () => {
    const missing = path.join(dir, 'missing.jsonl')
    expect(wholeLinesEnd(missing)).toBe(0)
    expect(() => wholeLinesEnd(missing, true)).toThrow()
  })
  it.each([false, true].flatMap((restart) => [0, 4, 10].map((covered) => ({ restart, covered }))))(
    'subtracts only the target native receipt: %j',
    ({ restart, covered }) => {
      const file = path.join(dir, 'receipts.jsonl')
      const text = '0123456789'
      let log = UnifiedLog.of(file)
      log.append([
        {
          type: 'assistant',
          uuid: 'recovery',
          sessionId: 'bridge',
          message: { id: 'provider', content: text },
          bridgeRecovery: {
            shownText: text,
            origin: { messageId: 'provider', sourceUuid: 'stream', start: 0, end: text.length },
          },
        },
      ])
      // A receipt from a different native ID must not suppress the range.
      fs.appendFileSync(
        file,
        row('foreign', {
          sessionId: 'other',
          message: { id: 'provider', content: '' },
          bridgeRecoveryMatched: text.length,
        }) + '\n',
      )
      fs.appendFileSync(
        file,
        row('receipt', {
          sessionId: 'target',
          message: { id: 'provider', content: '' },
          bridgeRecoveryMatched: covered,
        }) + '\n',
      )
      // Rebuild the offset index, as a fresh process would after a restart.
      if (restart) UnifiedLog.resetForTests()
      log = restart ? UnifiedLog.of(file) : new UnifiedLog(file)
      const items = readLogEntries(file).filter(({ entry }) => entry.uuid === 'recovery')
      const missing = log.missingFrom(items, (entry) => entry.sessionId === 'target')
      expect(missing.map(({ entry }) => entry.message?.content)).toEqual(
        covered === text.length ? [] : [[{ type: 'text', text: text.slice(covered) }]],
      )
      expect(log.missingFrom(items, (entry) => entry.sessionId === 'target')).toEqual(missing)
      if (covered > 0 && covered < text.length) {
        expect(missing[0]?.entry.bridgeRecovery?.origin).toMatchObject({ start: covered, end: text.length })
        expect(missing[0]?.entry.uuid).toBe(`recovery:range:${covered}:${text.length}`)
      }
    },
  )
  it('propagates read failures instead of acknowledging an empty final tail', () => {
    const file = path.join(dir, 'failure.jsonl')
    fs.writeFileSync(file, row('tail') + '\n')
    const spy = vi.spyOn(fs, 'readSync').mockImplementation(() => {
      throw new Error('read failed')
    })
    try {
      expect(() => wholeLinesEnd(file)).toThrow('read failed')
    } finally {
      spy.mockRestore()
    }
  })
  it('reads only the trailing byte to locate the end of a complete journal', () => {
    const file = path.join(dir, 'complete.jsonl')
    fs.writeFileSync(file, row('complete', {}, 120_000) + '\n')
    const size = fs.statSync(file).size
    const read = vi.spyOn(fs, 'readSync')
    try {
      expect(wholeLinesEnd(file)).toBe(size)
      expect(read).toHaveBeenCalledExactlyOnceWith(expect.any(Number), expect.any(Buffer), 0, 1, size - 1)
    } finally {
      read.mockRestore()
    }
  })
  it('completes short reads before finding the final newline', () => {
    const file = path.join(dir, 'short.jsonl')
    const text = row('tail') + '\n'
    fs.writeFileSync(file, text + 'partial tail')
    const read = fs.readSync.bind(fs)
    const spy = vi
      .spyOn(fs, 'readSync')
      .mockImplementation(((fd: number, buffer: Buffer, offset: number, length: number, position: number) =>
        read(fd, buffer, offset, Math.min(length, 3), position)) as typeof fs.readSync)
    try {
      expect(wholeLinesEnd(file)).toBe(Buffer.byteLength(text))
      cutTornTail(file)
      expect(fs.statSync(file).size).toBe(Buffer.byteLength(text))
    } finally {
      spy.mockRestore()
    }
  })
  it('repairs a multi-window torn record without loading the complete journal', () => {
    const file = path.join(dir, 'torn.jsonl')
    const prefix = row('complete', {}, 120_000) + '\n'
    fs.writeFileSync(file, prefix + 'x'.repeat(150_000))
    const reads = vi.spyOn(fs, 'readFileSync')
    try {
      cutTornTail(file)
      expect(reads).not.toHaveBeenCalled()
    } finally {
      reads.mockRestore()
    }
    expect(fs.readFileSync(file, 'utf8')).toBe(prefix)
  })
  it('finds the last main-chain uuid behind side chains, usage rows and lines over a chunk', () => {
    const file = path.join(dir, 'a.jsonl')
    fs.writeFileSync(
      file,
      [
        row('first'),
        row('main', {}, 700_000), // 1.4 MB: spans chunk boundaries
        row('side', { isSidechain: true }, 900_000),
        JSON.stringify({ type: 'system', subtype: 'api_usage', uuid: 'usage' }),
        '{"torn":',
      ].join('\n'),
    )
    expect(lastUuidIn(file)).toBe('main')
    expect(lastUuidIn(path.join(dir, 'missing.jsonl'))).toBeNull()
    fs.writeFileSync(file, row('only'))
    expect(lastUuidIn(file)).toBe('only')
  })

  it('knows every uuid of a log larger than a chunk and appends none twice', () => {
    const file = path.join(dir, 'b.jsonl')
    const ids = Array.from({ length: 300 }, (_, i) => `id-${i}`)
    fs.writeFileSync(file, ids.map((id, i) => row(id, { parentUuid: i ? ids[i - 1] : null }, 4_000)).join('\n') + '\n')
    expect(fs.statSync(file).size).toBeGreaterThan(2 * 1024 * 1024)
    const log = UnifiedLog.of(file)
    const before = fs.statSync(file).size
    log.append(ids.map((id) => JSON.parse(row(id))))
    expect(fs.statSync(file).size).toBe(before)
    log.append([JSON.parse(row('new'))])
    const last = JSON.parse(fs.readFileSync(file, 'utf8').trimEnd().split('\n').pop()!)
    expect(last).toMatchObject({ uuid: 'new', parentUuid: 'id-299' })
  })

  it('seeds a byte copy without the torn last line', () => {
    const source = path.join(dir, 'src.jsonl')
    const log = path.join(dir, 'log', 'c.jsonl')
    const whole = `${row('a', {}, 600_000)}\n${row('b')}\n`
    fs.writeFileSync(source, `${whole}{"torn":`)
    seedUnifiedLog(log, source)
    expect(fs.readFileSync(log, 'utf8')).toBe(whole)
    fs.writeFileSync(source, '{"no newline":')
    seedUnifiedLog(log, source)
    expect(fs.readFileSync(log, 'utf8')).toBe('')
    seedUnifiedLog(log, path.join(dir, 'missing.jsonl'))
    expect(fs.readFileSync(log, 'utf8')).toBe('')
  })

  it.each([false, true])('recovery checks only its indexed native rows, restart=%s', (restart) => {
    const file = path.join(dir, 'recovery.jsonl')
    const prefix = Array.from({ length: 300 }, (_, i) => row(`unrelated-${i}`, {}, 4_000)).join('\n') + '\n'
    const text = '001 Новая строка.\n002 Ещё один фрагмент.'
    const native = { type: 'assistant' as const, uuid: 'native', message: { id: 'provider', content: text } }
    fs.writeFileSync(file, prefix)
    let log = new UnifiedLog(file)
    log.append([native])
    if (restart) log = new UnifiedLog(file)
    const before = log.size()
    let bytes = 0
    const read = fs.readSync.bind(fs)
    const spy = vi.spyOn(fs, 'readSync').mockImplementation(((...args: Parameters<typeof fs.readSync>) => {
      const n = read(...args)
      bytes += n
      return n
    }) as typeof fs.readSync)
    try {
      log.append([
        {
          ...native,
          uuid: 'recovery',
          interruptedByUser: true,
          bridgeRecovery: {
            shownText: text,
            origin: { messageId: 'provider', sourceUuid: 'stream', start: 0, end: text.length },
          },
        },
      ])
      expect(log.size()).toBe(before)
      expect(bytes).toBeGreaterThan(0)
      expect(bytes).toBeLessThan(1024)
    } finally {
      spy.mockRestore()
    }
  })
  // The uuid index keeps ids, not the text they were read from: a regex capture
  // is a slice of its 1 MB chunk and pinned the whole log while a chat held
  // the writer (86 MB for one 37.8 MB log on the stand).
  it('keeps no chunk of the log alive through its uuid index', () => {
    v8.setFlagsFromString('--expose-gc')
    const gc = vm.runInNewContext('gc') as () => void
    const file = path.join(dir, 'large.jsonl')
    const rows = Array.from({ length: 16 }, (_, i) => row(`u${String(i).padStart(35, '0')}`, {}, 300_000))
    fs.writeFileSync(file, rows.join('\n') + '\n')
    gc()
    const before = process.memoryUsage().heapUsed
    const log = UnifiedLog.of(file)
    gc()
    const held = process.memoryUsage().heapUsed - before
    expect(log.has(`u${'0'.repeat(35)}`)).toBe(true)
    expect(held).toBeLessThan(3 * 1024 * 1024)
  })
})
