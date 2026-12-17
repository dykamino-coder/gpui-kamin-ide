import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, expect, it } from 'vitest'
import { readFile } from './file-system'
import { readLineWindow } from '@kamin/bridge-host/main/mcp/tools/read-range'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-window-'))
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))
const fixture = (name: string, contents: string) => {
  const file = path.join(dir, name)
  fs.writeFileSync(file, contents)
  return file
}

it.each([false, true])('checks UTF-8 bytes of numbered lines, streamed %s', async streamed => {
  const body = ('ж'.repeat(1000) + '\n').repeat(140)
  const file = fixture(String(streamed), body + (streamed ? 'x'.repeat(3 << 20) : ''))
  const result = await readFile({ file_path: file, limit: 140 })
  expect(result.isError).toBe(true)
  expect(result.content[0]?.text).toContain('Read fewer lines')
  expect((await readFile({ file_path: file, limit: 120 })).isError).toBeFalsy()
})

it('handles multibyte characters across chunks and a long line before another range', async () => {
  const head = 'x'.repeat((1 << 20) - 6)
  const file = fixture('across', '\uFEFF' + head + '\nA😀Б\r\n' + 'y'.repeat(3 << 20) + '\nlast\n')
  const read = (offset: number, limit: number) => readFile({ file_path: file, offset, limit })
  expect((await read(2, 1)).content[0]?.text).toBe('2\tA😀Б')
  expect((await read(3, 3)).content[0]?.text).toBe('3\t' + 'y'.repeat(2000) + '... [truncated]\n4\tlast\n5\t')
  expect((await read(7, 1)).content[0]?.text).toContain('file has 5 lines')
})

it('keeps a 2000-character CRLF line intact at a chunk boundary', async () => {
  const file = fixture('crlf', 'x'.repeat((1 << 20) - 2002) + '\n' + 'a'.repeat(2000) + '\r\n' + 'x'.repeat(2 << 20))
  const result = await readFile({ file_path: file, offset: 2, limit: 1 })
  expect(result.content[0]?.text).toBe('2\t' + 'a'.repeat(2000))
})

it('refuses an oversized range of empty lines before constructing all rows', async () => {
  const file = fixture('dense', 'start\n' + '\n'.repeat(3 << 20))
  const result = await readFile({ file_path: file, offset: 1, limit: 5_000_000 })
  expect(result.isError).toBe(true)
  expect(result.content[0]?.text).toContain('Read fewer lines')
})

it('counts the unread tail when limit is implicit', async () => {
  const file = fixture('count', 'а\n'.repeat(750_000))
  const view = await readLineWindow(file, 42, 2000, true)
  expect(view?.total()).toBe(750001)
  expect(view?.lines).toHaveLength(2000)
  expect(view?.more).toBe(true)
})

it('never splits a surrogate pair at the truncation boundary', async () => {
  const file = fixture('emoji', 'a'.repeat(1999) + '😀end')
  const result = await readFile({ file_path: file })
  expect(result.content[0]?.text).toBe('1\t' + 'a'.repeat(1999) + '... [truncated]')
})

it('counts the continuation notice in the response budget', async () => {
  // 2000 numbered lines, 6893 digits, 2000 tabs and 1999 separators.
  const fill = 256 * 1024 - 6893 - 2000 - 1999 - 1999 * 125 - 1
  const file = fixture('notice', 'x'.repeat(fill) + '\n' + ('a'.repeat(125) + '\n').repeat(1999) + 'tail')
  const result = await readFile({ file_path: file, offset: 1 })
  const withoutNotice = await readFile({ file_path: file, offset: 1, limit: 2000 })
  expect(withoutNotice.isError).toBeFalsy()
  expect(result.isError).toBe(true)
})
