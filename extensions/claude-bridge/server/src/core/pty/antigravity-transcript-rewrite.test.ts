// agy's /rewind that rewrites transcript.jsonl instead of appending to it
// (board item ag-rewind-transcript). The chat must show the new branch under
// the last step left unchanged, with its own uuids, as for an appended rewind
// and a Claude rewind; a rewritten file that did not get shorter included.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AntigravityTranscript } from './antigravity-transcript'

let root: string
let input: string
let output: string
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-rewrite-'))
  input = path.join(root, 'transcript.jsonl')
  output = path.join(root, 'projected.jsonl')
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

const line = (index: number, type: string, content: string, at = '2026-12-01T00:00:00Z') =>
  JSON.stringify({ step_index: index, source: 'MODEL', type, status: 'DONE', created_at: at, content }) + '\n'
type Row = { type: string; uuid: string; parentUuid: string | null; message?: { content: { text?: string }[] } }
const chat = (): Row[] =>
  fs
    .readFileSync(output, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((text) => JSON.parse(text) as Row)
    .filter((row) => row.type === 'user' || row.type === 'assistant')
const byText = (text: string) => chat().find((row) => row.message?.content[0]?.text === text)!

const kept = line(0, 'USER_INPUT', 'first') + line(1, 'PLANNER_RESPONSE', 'first answer')
const dropped = line(2, 'USER_INPUT', 'second') + line(3, 'PLANNER_RESPONSE', 'second answer')

function expectBranch(): void {
  const again = byText('again')
  expect(again).toBeDefined()
  // A sibling of the message rewound to: the chat shows only the new branch.
  expect(again.parentUuid).toBe(byText('second').parentUuid)
  expect(again.uuid).not.toBe(byText('second').uuid)
  expect(byText('again answer').parentUuid).toBe(again.uuid)
  const uuids = chat().map((row) => row.uuid)
  expect(new Set(uuids).size).toBe(uuids.length)
}

describe('a /rewind that rewrites the native transcript', () => {
  it('forks from the last unchanged step when the file got shorter first', () => {
    fs.writeFileSync(input, kept + dropped)
    const diagnostic = vi.fn()
    const mapper = new AntigravityTranscript(input, output, 'native', diagnostic)
    mapper.drain()
    fs.writeFileSync(input, kept)
    mapper.drain()
    fs.appendFileSync(input, line(2, 'USER_INPUT', 'again', '2026-12-02T00:00:00Z'))
    fs.appendFileSync(input, line(3, 'PLANNER_RESPONSE', 'again answer', '2026-12-02T00:00:01Z'))
    mapper.drain()
    expect(diagnostic).toHaveBeenCalledWith('native conversation rewound')
    expectBranch()
  })

  it.each([
    ['as long as before', 'again'.padEnd(dropped.length - kept.length, ' ')],
    ['longer than before', 'again'.padEnd(dropped.length * 2, ' ')],
  ])('recognises a rewritten file %s and keeps the new message', (_name, padding) => {
    fs.writeFileSync(input, kept + dropped)
    const diagnostic = vi.fn()
    new AntigravityTranscript(input, output, 'native', diagnostic).drain()
    // The same file, rewritten in place from the rewound step on.
    const again = JSON.stringify({
      step_index: 2,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      status: 'DONE',
      created_at: '2026-12-02T00:00:00Z',
      content: 'again',
      note: padding,
    })
    const rewritten = kept + again + '\n' + line(3, 'PLANNER_RESPONSE', 'again answer', '2026-12-02T00:00:01Z')
    expect(Buffer.byteLength(rewritten)).toBeGreaterThanOrEqual(Buffer.byteLength(kept + dropped))
    fs.writeFileSync(input, rewritten)
    // A new process reads it: the seal is kept with the cursor.
    new AntigravityTranscript(input, output, 'native', diagnostic).drain()
    expect(diagnostic).toHaveBeenCalledWith('native transcript rewritten')
    expect(diagnostic).not.toHaveBeenCalledWith('invalid JSON')
    expectBranch()
  })

  it('does not take an appended file for a rewritten one', () => {
    fs.writeFileSync(input, kept)
    const diagnostic = vi.fn()
    const mapper = new AntigravityTranscript(input, output, 'native', diagnostic)
    mapper.drain()
    fs.appendFileSync(input, dropped)
    mapper.drain()
    expect(diagnostic).not.toHaveBeenCalledWith('native transcript rewritten')
    expect(chat().map((row) => row.message?.content[0]?.text)).toEqual([
      'first',
      'first answer',
      'second',
      'second answer',
    ])
  })
})

it.each([false, true])('retains a pending fork through reopens (rewrite twice %s)', (twice) => {
  fs.writeFileSync(input, kept + dropped)
  const m = new AntigravityTranscript(input, output, 'native', vi.fn())
  m.drain()
  fs.writeFileSync(input, twice ? kept + line(2, 'USER_INPUT', 'second') : kept)
  m.drain()
  const resumed = new AntigravityTranscript(input, output, 'native', vi.fn())
  if (twice) fs.writeFileSync(input, kept)
  resumed.drain()
  fs.appendFileSync(input, line(2, 'USER_INPUT', 'again') + line(3, 'PLANNER_RESPONSE', 'again answer'))
  new AntigravityTranscript(input, output, 'native', vi.fn()).drain()
  expectBranch()
  new AntigravityTranscript(input, output, 'native', vi.fn()).drain()
  expect(chat()).toHaveLength(6)
  expect(fs.existsSync(output + '.steps.prev')).toBe(false)
})
