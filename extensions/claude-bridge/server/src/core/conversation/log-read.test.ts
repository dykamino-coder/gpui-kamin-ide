// Reading a journal from its end: every line whole, in every place of a chunk's
// edge, and a line of many megabytes read in one pass.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'
import { visitLinesBackwards } from './log-read'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'log-read-'))
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

function read(text: string): string[] {
  const file = path.join(dir, 'log.jsonl')
  fs.writeFileSync(file, text)
  const lines: string[] = []
  visitLinesBackwards(file, (line) => {
    lines.push(line)
    return false
  })
  return lines
}

const MB = 1024 * 1024

it.each([
  ['ends in a line break', `a\n${'я'.repeat(MB)}\nb\n`],
  ['ends in a torn line', `${'x'.repeat(3 * MB)}\n{"torn`],
  ['has a break at the edge of a chunk', `first\n${'y'.repeat(MB - 1)}\n${'z'.repeat(MB)}`],
  ['has a break right after the edge of a chunk', `first\n${'y'.repeat(MB)}\n${'z'.repeat(MB - 1)}`],
  ['has empty lines', `\n\n${'w'.repeat(2 * MB)}\n\n`],
])('reads a journal that %s', (_, text) => {
  // The first line has nothing before it: an empty one there is not reported.
  const expected = text.split('\n').reverse()
  if (expected.at(-1) === '') expected.pop()
  expect(read(text).map((line) => line.length)).toEqual(expected.map((line) => line.length))
  expect(read(text)).toEqual(expected)
})

it('copies a long line once, however many chunks it spans', () => {
  const concat = vi.spyOn(Buffer, 'concat')
  try {
    expect(read(`{"id":1}\n${'p'.repeat(16 * MB)}\n{"id":2}\n`)).toHaveLength(4)
    const copied = concat.mock.results.reduce((sum, { value }) => sum + (value as Buffer).length, 0)
    expect(copied).toBeLessThan(17 * MB)
  } finally {
    concat.mockRestore()
  }
})
