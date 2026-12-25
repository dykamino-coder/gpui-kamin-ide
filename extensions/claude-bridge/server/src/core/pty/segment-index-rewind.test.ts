// Journals of Claude Code 2.1.354; see packages/client/test/branch-segments.test.ts.
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { JsonlWatcher } from './jsonl-watcher'
import { partsOf } from './jsonl-watcher.test-support'
import type { SegmentIndex } from './segment-index'
import { SegmentIndexBuilder } from './segment-index-builder'
import { readChatPage } from './jsonl-page'
import { segmentRange } from './transcript-reader'

const FIXTURES = new URL('../../../../packages/client/test/fixtures/claude-rewind/', import.meta.url)
const recorded = (name: string): string => readFileSync(new URL(`${name}.jsonl`, FIXTURES), 'utf8')
const lines = (text: string): string[] => text.split('\n').filter(Boolean)

function indexed(text: string, resumeAfter?: number): SegmentIndex {
  let builder = new SegmentIndexBuilder()
  let pos = 0
  for (const [i, line] of lines(text).entries()) {
    if (i === resumeAfter) builder = SegmentIndexBuilder.resume(JSON.parse(JSON.stringify(builder.checkpoint())))
    const end = pos + Buffer.byteLength(line) + 1
    builder.add(JSON.parse(line) as JsonlEntry, pos, end)
    pos = end
  }
  const { boundaries, counts, left } = builder.build()
  return { boundaries, counts, ...(left && { left }) }
}

/** The bytes a rewind left: from the line that says `from` to the one that says `to`. */
const between = (text: string, from: string, to: string): [number, number] => {
  const at = (word: string): number => text.lastIndexOf('\n', text.lastIndexOf(`"content":"say ${word}"`)) + 1
  return [at(from), at(to)]
}

it('takes a compaction the chat went back behind out of the index', () => {
  const text = recorded('before')
  expect(indexed(text)).toEqual({ boundaries: [], counts: [4], left: [between(text, 'bravo', 'delta')] })
})

it('keeps one range for repeated rewinds to one message', () => {
  const text = recorded('again')
  expect(indexed(text)).toEqual({ boundaries: [], counts: [4], left: [between(text, 'bravo', 'echo')] })
})

it('splits only at the compaction made after the rewind, and its first part holds the whole file before it', async () => {
  const text = recorded('then-compact')
  const index = indexed(text)
  expect(index.counts).toEqual([4, 2])
  expect(index.left).toEqual([between(text, 'bravo', 'delta')])
  const boundary = index.boundaries[0]!
  expect(text.slice(0, boundary.pos).match(/compact_boundary/g)).toHaveLength(1)
  const dir = mkdtempSync(join(tmpdir(), 'rewind-index-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'chat.jsonl'), text)
  expect(await segmentRange(join(dir, 'chat.jsonl'), index, '', boundary.ts)).toEqual({ lower: 0, upper: boundary.pos })
})

it('names what was left when a compaction, not a message, followed the rewind', () => {
  const text = recorded('rewind-compact')
  const { boundaries, counts, left } = indexed(text)
  const from = between(text, 'bravo', 'echo')[0]
  expect({ counts, left }).toEqual({ counts: [2, 2], left: [[from, boundaries[0]!.pos]] })
  // "Summarize from here" names an older row too, but leaves nothing.
  expect(indexed(recorded('summarize-from')).left).toBeUndefined()
})

it('gives the same index after a stop and a resume at any line', () => {
  for (const name of [
    'before',
    'again',
    'then-compact',
    'compact-command',
    'auto',
    'auto-rewind',
    'rewind-compact',
    'tail-compact',
  ]) {
    const text = recorded(name)
    const whole = indexed(text)
    for (let cut = 0; cut < lines(text).length; cut++) expect(indexed(text, cut), `${name} at ${cut}`).toEqual(whole)
  }
})

it('reads nothing the chat left when it asks for older messages', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-page-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'chat.jsonl')
  for (const name of ['before', 'again', 'then-compact', 'rewind-compact']) {
    const text = recorded(name)
    writeFileSync(file, text)
    const [[from, to]] = indexed(text).left as [[number, number]]
    const pos = (page: { records: JsonlEntry[] }) => page.records.map((row) => (row as { _pos?: number })._pos!)
    const all = pos(await readChatPage(file, Infinity))
    const shown = all.filter((at) => at < from || at >= to)
    expect(shown.length, name).toBeLessThan(all.length)
    expect(pos(await readChatPage(file, Infinity, 0, { left: [[from, to]] })), name).toEqual(shown)
  }
})

it('passes over what the chat left without reading it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rewind-page-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'chat.jsonl')
  const said = (uuid: string, size = 1): string =>
    JSON.stringify({ type: 'user', uuid, message: { role: 'user', content: 'x'.repeat(size) } }) + '\n'
  const first = said('first')
  const gone = said('gone', 100_000).repeat(50)
  writeFileSync(file, first + gone + said('last'))
  const from = Buffer.byteLength(first)
  const to = from + Buffer.byteLength(gone)
  const asked = await readChatPage(file, to, 0, { left: [[from, to]] })
  expect(asked.records.map((row) => row.uuid)).toEqual(['first'])
  expect(asked.bytesRead).toBe(from)
  // Back to the first message of the chat: nothing older is left to ask for.
  const start = await readChatPage(file, Infinity, 0, { left: [[0, to]] })
  expect(start.records.map((row) => row.uuid)).toEqual(['last'])
  expect(start.nextPos).toBe(0)
})

it('announces a rewind that arrives while the chat is open', async () => {
  const text = recorded('before')
  const from = text.lastIndexOf('\n', text.indexOf('"content":"say delta"')) + 1
  const dir = mkdtempSync(join(tmpdir(), 'rewind-live-'))
  const file = join(dir, 'chat.jsonl')
  writeFileSync(file, text.slice(0, from))
  const indexes: SegmentIndex[] = []
  const watcher = new JsonlWatcher(
    0,
    () => true,
    (status) => {
      if (status.segmentIndex) indexes.push(status.segmentIndex as SegmentIndex)
    },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    () => true,
    { mode: 'paged' },
  )
  onTestFinished(() => {
    watcher.stop()
    rmSync(dir, { recursive: true, force: true })
  })
  partsOf(watcher).at.filePath = file
  watcher.replayAll()
  await expect.poll(() => indexes.at(-1)?.boundaries.length, { timeout: 5_000 }).toBe(1)
  expect(indexes.at(-1)!.left).toBeUndefined()
  appendFileSync(file, text.slice(from))
  await expect.poll(() => indexes.at(-1)?.left, { timeout: 5_000 }).toEqual([between(text, 'bravo', 'delta')])
  expect(indexes.at(-1)).toMatchObject({ boundaries: [], counts: [4] })
})
