import { testDirectorySync } from '../../../test-support/test-directory.mts'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  indexStats,
  lineIndex,
  resetLineIndexForTests,
  seekLineStart,
  STRIDE,
  tailStart,
  totalLines,
} from './line-index'
import { CHUNK_BYTES, MAX_LINE_BYTES, readLines, readerStats, readLineContinuation, readByteRange } from './line-reader'

async function seekLine(fh: fsp.FileHandle, idx: Awaited<ReturnType<typeof lineIndex>>, index: number) {
  const start = await seekLineStart(fh, idx, index)
  if (start === null) return null
  for await (const line of readLines(fh, start, index)) return line
  return null
}

let dir = ''
beforeEach(() => {
  dir = testDirectorySync(path.join(os.tmpdir(), 'line-index-'))
  resetLineIndexForTests()
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const lineText = (i: number) => JSON.stringify({ i, kind: i % 7 === 0 ? 'keep' : 'skip', pad: 'x'.repeat(i % 50) })

async function withFile<T>(file: string, fn: (fh: fsp.FileHandle) => Promise<T>): Promise<T> {
  const fh = await fsp.open(file, 'r')
  try {
    return await fn(fh)
  } finally {
    await fh.close()
  }
}

describe('sparse line index', () => {
  it('seeks every line and the trailing fragment like a full scan', async () => {
    const file = path.join(dir, 'a.jsonl')
    const n = STRIDE * 3 + 17
    fs.writeFileSync(file, Array.from({ length: n }, (_, i) => lineText(i)).join('\n') + '\n' + '{"torn":')
    await withFile(file, async (fh) => {
      const idx = await lineIndex(file, fh)
      expect(totalLines(idx)).toBe(n + 1)
      for (const i of [0, 1, STRIDE - 1, STRIDE, STRIDE + 1, 2 * STRIDE + 5, n - 1]) {
        expect((await seekLine(fh, idx, i))!.text).toBe(lineText(i))
      }
      expect((await seekLine(fh, idx, n))!.text).toBe('{"torn":')
      expect(await seekLine(fh, idx, n + 1)).toBeNull()
    })
  })

  it('scans only appended bytes and starts over for a rewritten file', async () => {
    const file = path.join(dir, 'b.jsonl')
    fs.writeFileSync(file, Array.from({ length: 3000 }, (_, i) => lineText(i)).join('\n') + '\n')
    const first = fs.statSync(file).size
    await withFile(file, (fh) => lineIndex(file, fh))
    await withFile(file, (fh) => lineIndex(file, fh))
    expect(indexStats).toMatchObject({ builds: 1, extends: 0, bytesScanned: first })
    const more = Array.from({ length: 10 }, (_, i) => lineText(3000 + i)).join('\n') + '\n'
    fs.appendFileSync(file, more)
    await withFile(file, async (fh) => {
      const idx = await lineIndex(file, fh)
      expect(totalLines(idx)).toBe(3010)
      expect((await seekLine(fh, idx, 3005))!.text).toBe(lineText(3005))
    })
    expect(indexStats).toMatchObject({ builds: 1, extends: 1, bytesScanned: first + Buffer.byteLength(more) })
    // A repair cuts the tail: shorter file, index rebuilt.
    fs.writeFileSync(file, lineText(0) + '\n' + lineText(1) + '\n')
    await withFile(file, async (fh) => {
      const idx = await lineIndex(file, fh)
      expect(totalLines(idx)).toBe(2)
      expect((await seekLine(fh, idx, 1))!.text).toBe(lineText(1))
    })
    expect(indexStats.builds).toBe(2)
  })

  it('finds the last N matching lines across index blocks', async () => {
    const file = path.join(dir, 'c.jsonl')
    const n = STRIDE * 4
    fs.writeFileSync(file, Array.from({ length: n }, (_, i) => lineText(i)).join('\n') + '\n')
    const keep = (t: string | null) => t !== null && t.includes('"keep"')
    const expected = Array.from({ length: n }, (_, i) => i).filter((i) => i % 7 === 0)
    await withFile(file, async (fh) => {
      const idx = await lineIndex(file, fh)
      for (const want of [1, 5, 200, 500, expected.length, expected.length + 10]) {
        const line = await tailStart(fh, idx, want, keep)
        expect(line!.index).toBe(expected[Math.max(0, expected.length - want)])
      }
      expect(await tailStart(fh, idx, 3, () => false)).toBeNull()
    })
  })
})

describe('bounded transcript windows', () => {
  it('does not read or decode preceding tool results to locate a short tail', async () => {
    const file = path.join(dir, 'huge.jsonl')
    const prefix = ('x'.repeat(CHUNK_BYTES * 3) + '\n').repeat(3)
    fs.writeFileSync(file, prefix + 'last\n')
    await withFile(file, async (fh) => {
      const idx = await lineIndex(file, fh)
      readerStats.peakBufferedBytes = 0
      const read = vi.spyOn(fh, 'read')
      expect(await seekLineStart(fh, idx, 3)).toBe(prefix.length)
      expect(read).toHaveBeenCalledTimes(1)
      expect(read.mock.calls[0]![0]).toHaveLength(CHUNK_BYTES)
      expect(readerStats.peakBufferedBytes).toBe(0)
    })
  })

  it('counts byte offsets across chunk boundaries from either direction and preserves blank lines', async () => {
    const file = path.join(dir, 'offsets.jsonl')
    const rows = ['', 'a'.repeat(CHUNK_BYTES), 'Ж', '', 'x', '🌐'.repeat(CHUNK_BYTES), '', 'z']
    fs.writeFileSync(file, rows.join('\n') + '\n')
    await withFile(file, async (fh) => {
      const idx = await lineIndex(file, fh)
      let start = 0
      for (const [index, row] of rows.entries()) {
        expect(await seekLineStart(fh, idx, index)).toBe(start)
        start += Buffer.byteLength(row) + 1
      }
      expect(await seekLineStart(fh, idx, rows.length)).toBeNull()
    })
  })

  it('batches sustained reads without losing a UTF-8 character at the buffer change', async () => {
    const file = path.join(dir, 'sustained.jsonl')
    const mib = 1024 * 1024
    const first = 'a'.repeat(mib - 1) + '🌐'
    fs.writeFileSync(file, first + '\n' + 'b'.repeat(3 * mib) + '\nend')
    await withFile(file, async (fh) => {
      const read = vi.spyOn(fh, 'read')
      const rows = []
      for await (const row of readLines(fh)) rows.push(row)
      expect(rows[0]!.text).toBe(first)
      expect(rows[2]).toEqual({ index: 2, start: 4 * mib + 5, end: 4 * mib + 8, text: 'end' })
      expect(read.mock.calls[0]![0]).toHaveLength(CHUNK_BYTES)
      expect(read.mock.calls.length).toBeLessThan(32)
    })
  })

  it('reuses large fragments without carrying stale data across rows or a discarded line', async () => {
    const file = path.join(dir, 'pool.jsonl')
    const mib = 1024 * 1024
    const rows = ['a'.repeat(3 * mib), 'b'.repeat(4 * mib), '雪'.repeat(mib), 'c'.repeat(2 * mib)]
    fs.writeFileSync(file, rows.join('\n'))
    await withFile(file, async (fh) => {
      for await (const row of readLines(fh, 0, 0, 3 * mib)) {
        expect(row.text).toBe(row.index === 1 ? null : rows[row.index])
      }
    })
  })

  it('can skip decoding impossible rows while retaining offsets, split candidates and oversize markers', async () => {
    const file = path.join(dir, 'filter.jsonl')
    const bulk = 'x'.repeat(CHUNK_BYTES * 2)
    fs.writeFileSync(file, [bulk, 'Ж' + bulk, bulk + 'Ж', 'ok', bulk + 'long', bulk].join('\n'))
    await withFile(file, async (fh) => {
      const rows = []
      const possible = (part: Buffer) => part.includes(0xd0)
      for await (const row of readLines(fh, 0, 0, bulk.length + 2, undefined, possible)) rows.push(row)
      expect(rows.map((r) => r.text)).toEqual(['', 'Ж' + bulk, bulk + 'Ж', '', null, ''])
      expect(rows[1]!.start).toBe(bulk.length + 1)
      expect(rows[5]!.end).toBe(fs.statSync(file).size)
    })
  })

  it('decodes a split character, discards only oversized rows and keeps a torn final fragment', async () => {
    const file = path.join(dir, 'chunks.jsonl')
    const exact = 'x'.repeat(CHUNK_BYTES - 1) + '🌐'
    const cap = Buffer.byteLength(exact)
    fs.writeFileSync(file, [exact, exact + '!', '', 'a\r', exact].join('\n'))
    await withFile(file, async (fh) => {
      const rows = []
      for await (const row of readLines(fh, 0, 0, cap)) rows.push(row.text)
      expect(rows).toEqual([exact, null, '', 'a\r', exact])
    })
  })

  it('reads each continuation once, retaining complete UTF-8 characters up to the page boundary', async () => {
    const file = path.join(dir, 'utf8.jsonl')
    const text = 'AЖ雪🌐Z'
    fs.writeFileSync(file, text + '\nnext')
    await withFile(file, async (fh) => {
      const read = vi.spyOn(fh, 'read')
      for (let n = 1; n <= Buffer.byteLength(text); n++) {
        const expected = Buffer.from(text)
          .subarray(0, n)
          .toString()
          .replace(/\uFFFD$/, '')
        read.mockClear()
        const page = await readLineContinuation(fh, 0, n)
        expect(read).toHaveBeenCalledTimes(1)
        expect(page.bytes.toString()).toBe(expected)
        expect((await readByteRange(fh, 0, n, Buffer.byteLength(text))).toString()).toBe(expected)
      }
      expect((await readLineContinuation(fh, 0, 100)).bytes.toString()).toBe(text)
    })
  })
})

it('stops a filtered tail before earlier large rows and counts blank and unterminated rows backwards', async () => {
  const file = path.join(dir, 'reverse.jsonl')
  const rows = ['', 'a'.repeat(CHUNK_BYTES - 1), '', '🌐'.repeat(CHUNK_BYTES), 'last']
  for (const suffix of ['', '\n']) {
    fs.writeFileSync(file, rows.join('\n') + suffix)
    await withFile(file, async (fh) => {
      const idx = await lineIndex(file, fh)
      const read = vi.spyOn(fh, 'read')
      const matches = vi.fn((s: string | null) => !!s)
      expect((await tailStart(fh, idx, 1, matches))?.index).toBe(4)
      expect(read).toHaveBeenCalledTimes(1)
      expect(matches).toHaveBeenCalledExactlyOnceWith('last')
      const seen: Array<string | null> = []
      const first = await tailStart(fh, idx, 10, (text) => {
        seen.push(text)
        return true
      })
      expect(seen).toEqual([...rows].reverse())
      expect(first).toEqual({ start: 0, end: 0, index: 0, text: null })
    })
  }
})

it('keeps an oversized row matchable without decoding any of it', async () => {
  const file = path.join(dir, 'oversize.jsonl')
  fs.writeFileSync(file, 'small\n' + 'x'.repeat(MAX_LINE_BYTES + 1) + '\nlast')
  await withFile(file, async (fh) => {
    const idx = await lineIndex(file, fh)
    const first = await tailStart(fh, idx, 1, (text) => text === null)
    expect(first).toEqual({ index: 1, start: 6, end: MAX_LINE_BYTES + 7, text: null })
  })
})

it('shares an in-flight scan across readers without letting an old snapshot replace a new one', async () => {
  const file = path.join(dir, 'concurrent.jsonl')
  fs.writeFileSync(file, 'one\n')
  await withFile(file, async (fh) => {
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const read = fh.read.bind(fh)
    const snapshot = await fh.stat()
    const slow = {
      stat: async () => snapshot,
      async read(buf: Buffer, offset: number, length: number, pos: number) {
        entered.resolve()
        await release.promise
        return read(buf, offset, length, pos)
      },
    } as fsp.FileHandle
    const old = lineIndex(file, slow)
    await entered.promise
    const joined = lineIndex(file, slow)
    fs.appendFileSync(file, 'two\n')
    try {
      // Let the newer scan finish while the two original readers are paused.
      const current = await lineIndex(file, fh)
      expect(current.lines).toBe(2)
      release.resolve()
      expect(await joined).toBe(await old)
      expect((await old).lines).toBe(1)
      expect(await lineIndex(file, fh)).toBe(current)
      expect(indexStats).toMatchObject({ builds: 2, bytesScanned: 12 })
    } finally {
      release.resolve()
    }
  })
})

it('retries a failed scan rather than keeping a rejected promise', async () => {
  const file = path.join(dir, 'failed.jsonl')
  fs.writeFileSync(file, 'one\n')
  await withFile(file, async (fh) => {
    vi.spyOn(fh, 'read').mockRejectedValueOnce(new Error('read failed'))
    await expect(lineIndex(file, fh)).rejects.toThrow('read failed')
    expect((await lineIndex(file, fh)).lines).toBe(1)
    expect(indexStats.builds).toBe(2)
  })
})
