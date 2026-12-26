import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  HISTORY_PAGE_BYTES,
  HISTORY_PAGE_RECORDS,
  HISTORY_SKIP_BYTES,
  readChatPage,
  readHistoryPage,
} from './jsonl-page'
import { SegmentIndexBuilder } from './segment-index-builder'

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})
async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'history-page-'))
  dirs.push(dir)
  return join(dir, 'conversation.jsonl')
}
const line = (row: unknown) => `${JSON.stringify(row)}\n`

describe('bounded history pages', () => {
  it('keeps a split Claude summary, prose and calls together across a page limit', async () => {
    const file = await fixture()
    const parts = ['thinking', 'text', 'tool_use'].map((type, apiBlockIndex) => ({
      type: 'assistant',
      uuid: type,
      message: { id: 'answer', content: [{ type }] },
      apiBlockIndex,
    }))
    await writeFile(file, [...parts, { type: 'user', uuid: 'result' }].map(line).join(''))
    const end = await readHistoryPage(file, Infinity, 0, 3)
    expect(end.records.map((r) => r.uuid)).toEqual(['result'])
    const previous = await readHistoryPage(file, end.nextPos, 0, 3)
    expect(previous.records.map((r) => r.uuid)).toEqual(['thinking', 'text', 'tool_use'])
    expect(previous.nextPos).toBe(0)
    // When a message itself exceeds the limit, make progress without dropping a block.
    const bounded = await readHistoryPage(file, end.nextPos, 0, 2)
    expect(bounded.records.map((r) => r.uuid)).toEqual(['text', 'tool_use'])
    expect(bounded.nextPos).toBeLessThan(end.nextPos)
  })
  it('pages every transcript row across bookkeeping windows and oversized rows', async () => {
    const file = await fixture()
    let seed = 42
    const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32
    const rows: unknown[] = []
    const expected: string[] = []
    for (let i = 0; i < 12; i++) {
      expected.push('assistant-' + i)
      rows.push({
        type: 'assistant',
        uuid: expected.at(-1),
        message: { content: 'x'.repeat(Math.floor(HISTORY_PAGE_BYTES * (0.8 + random()))) },
      })
      for (let j = 0; j < 3; j++)
        rows.push({ type: 'file-history-snapshot', padding: 'x'.repeat(Math.floor(random() * 5000)) })
    }
    await writeFile(file, rows.map(line).join(''))
    let before = Infinity
    const actual: string[] = []
    for (let i = 0; i < 100 && before > 0; i++) {
      const page = await readHistoryPage(file, before)
      expect(page.nextPos).toBeLessThan(before)
      actual.unshift(...page.records.map((row) => row.uuid!))
      before = page.nextPos
    }
    expect(actual).toEqual(expected)
  })
  it('paints a 256 MiB transcript tail without reading or transmitting its prefix', async () => {
    const file = await fixture()
    const fh = await open(file, 'w')
    const block = Buffer.from(
      Array.from({ length: 256 }, (_, i) =>
        line({ type: 'user', uuid: `prefix-${i}`, message: { content: 'x'.repeat(4000) } }),
      ).join(''),
    )
    let size = 0
    try {
      while (size < 256 * 1024 * 1024) {
        await fh.write(block)
        size += block.length
      }
      const tail = Array.from({ length: 600 }, (_, i) =>
        line({ type: 'assistant', uuid: `tail-${i}`, message: { content: 'recent' } }),
      ).join('')
      await fh.write(tail)
      size += Buffer.byteLength(tail)
    } finally {
      await fh.close()
    }
    const began = performance.now()
    const page = await readHistoryPage(file, Infinity)
    expect(performance.now() - began).toBeLessThan(2000)
    expect(page.bytesRead).toBeLessThanOrEqual(HISTORY_PAGE_BYTES)
    expect(page.records).toHaveLength(HISTORY_PAGE_RECORDS)
    expect(page.records[0]?.uuid).toBe('tail-400')
    expect(page.records.at(-1)?.uuid).toBe('tail-599')
    expect(page.endPos).toBe(size)
    const older = await readHistoryPage(file, page.nextPos)
    expect(older.records[0]?.uuid).toBe('tail-200')
    expect(older.records.at(-1)?.uuid).toBe('tail-399')
  }, 15000)

  it('keeps every idle-compaction tail row on its physical side of the boundary', async () => {
    const file = await fixture()
    const rows = [
      { type: 'system', subtype: 'compact_boundary', uuid: 'b1', timestamp: '2026-10-27T14:32:00Z' },
      { type: 'assistant', uuid: 'wrong-session', timestamp: '2026-10-29T13:00:00Z' },
      { type: 'assistant', uuid: 'waiting', timestamp: '2026-10-29T14:55:59Z' },
      {
        type: 'user',
        uuid: 'notification',
        isMeta: true,
        message: { content: '<task-notification>completed</task-notification>' },
      },
      {
        type: 'assistant',
        uuid: 'final-table',
        parentUuid: 'notification',
        timestamp: '2026-10-29T14:56:30Z',
        message: { content: '0.7 MB instead of 5.4' },
      },
      { type: 'system', subtype: 'turn_duration', uuid: 'duration', durationMs: 37000 },
      {
        type: 'system',
        subtype: 'compact_boundary',
        uuid: 'b2',
        logicalParentUuid: 'final-table',
        timestamp: '2026-10-29T14:56:00Z',
        compactMetadata: { trigger: 'auto' },
      },
      { type: 'user', isCompactSummary: true, uuid: 'summary' },
      { type: 'assistant', uuid: 'current' },
    ]
    const builder = new SegmentIndexBuilder()
    const positions: number[] = []
    let pos = 0
    for (const row of rows) {
      positions.push(pos)
      builder.add(row as never, pos)
      pos += Buffer.byteLength(line(row))
    }
    await writeFile(file, rows.map(line).join(''))
    const boundaries = builder.build().boundaries
    expect(boundaries.map((b) => b.pos)).toEqual([positions[0], positions[6]])
    const archive = await readHistoryPage(file, boundaries[1]!.pos!, boundaries[0]!.pos!)
    expect(archive.records.map((r) => r.uuid)).toEqual(rows.slice(0, 6).map((r) => r.uuid))
    const current = await readHistoryPage(file, Infinity, boundaries[1]!.pos!)
    expect(current.records.map((r) => r.uuid)).toEqual(['b2', 'summary', 'current'])
  })

  it('does not advance past an unfinished live row and reads oversized rows whole', async () => {
    const file = await fixture()
    const first = line({ type: 'user', uuid: 'first' })
    const huge = line({ type: 'assistant', uuid: 'huge', message: { content: 'я'.repeat(HISTORY_PAGE_BYTES) } })
    await writeFile(file, first + huge + '{"type":"assistant"')
    const page = await readHistoryPage(file, Infinity)
    expect(page.records.at(-1)?.uuid).toBe('huge')
    expect(page.endPos).toBe(Buffer.byteLength(first + huge))
  })
})

it('filters only top-level snapshots in history pages', async () => {
  const file = await fixture()
  const content =
    line({ type: 'user', uuid: 'nested', payload: { type: 'file-history-snapshot' } }) +
    '{"type": "file-history-snapshot", "uuid": "skip"}\n'
  await writeFile(file, content)
  const page = await readHistoryPage(file, Infinity)
  expect(page.records.map((r) => r.uuid)).toEqual(['nested'])
  expect(page.endPos).toBe(Buffer.byteLength(content))
})

it('uses byte cursors across blank, malformed and non-ASCII rows with a partial tail', async () => {
  const file = await fixture()
  const a = '\n' + line({ type: 'user', uuid: '🚀' }) + 'bad\n'
  const b = line({ type: 'assistant', uuid: 'ответ' })
  await writeFile(file, a + b + '\n{"unfinished"')
  const page = await readHistoryPage(file, Infinity, 0, 1)
  expect(page.nextPos).toBe(Buffer.byteLength(a))
  expect(page.records).toMatchObject([{ uuid: 'ответ', _pos: Buffer.byteLength(a), _posEnd: Buffer.byteLength(a + b) }])
  const previous = await readHistoryPage(file, page.nextPos)
  expect(previous.records).toMatchObject([{ uuid: '🚀', _pos: 1 }])
  expect((await readHistoryPage(file, previous.nextPos)).nextPos).toBe(0)
  expect((await readHistoryPage(file, 0)).records).toEqual([])
})

describe('the page of a chat', () => {
  const blob = line({ type: 'api-request-blob', hash: 'h', message: 'x'.repeat(30_000) })
  const said = (uuid: string) => line({ type: 'user', uuid, message: { role: 'user', content: uuid } })

  it('goes on past the records a chat has no use for until there is a message', async () => {
    const file = await fixture()
    await writeFile(file, said('first') + blob.repeat(300) + said('last'))
    const newest = await readChatPage(file, Infinity)
    expect(newest.records.map((r) => r.uuid)).toEqual(['last'])
    const older = await readChatPage(file, newest.nextPos)
    expect(older.records.map((r) => r.uuid)).toEqual(['first'])
    expect(older.nextPos).toBe(0)
  })

  it('leaves such records out of a page that has messages', async () => {
    const file = await fixture()
    await writeFile(
      file,
      said('a') + line({ type: 'cost-state' }) + line({ type: 'mode', mode: 'default' }) + said('b'),
    )
    expect((await readChatPage(file, Infinity)).records.map((r) => r.uuid ?? r.type)).toEqual(['a', 'mode', 'b'])
  })

  it('reads a bounded part of the file for one request and stops when nobody waits', async () => {
    const file = await fixture()
    await writeFile(file, said('first') + blob.repeat(Math.ceil((HISTORY_SKIP_BYTES * 1.5) / blob.length)))
    const page = await readChatPage(file, Infinity)
    expect(page.records).toEqual([])
    expect(page.bytesRead).toBeGreaterThanOrEqual(HISTORY_SKIP_BYTES)
    expect(page.bytesRead).toBeLessThan(HISTORY_SKIP_BYTES + 2 * HISTORY_PAGE_BYTES)
    // The cursor goes on from there: the next request finds the message.
    expect((await readChatPage(file, page.nextPos)).records.map((r) => r.uuid)).toEqual(['first'])
    expect((await readChatPage(file, Infinity, 0, { wanted: () => false })).bytesRead).toBeLessThan(
      2 * HISTORY_PAGE_BYTES,
    )
  })

  it('does not look below the lower end of its range', async () => {
    const file = await fixture()
    const below = said('of another part')
    await writeFile(file, below + blob.repeat(40))
    const page = await readChatPage(file, Infinity, Buffer.byteLength(below))
    expect(page.records).toEqual([])
    expect(page.nextPos).toBe(Buffer.byteLength(below))
  })
})
