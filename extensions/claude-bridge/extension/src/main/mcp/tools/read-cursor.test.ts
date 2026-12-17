import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { clearFileCache, invalidateFileCache } from '@kamin/bridge-host/main/utils/file-read-cache'
import { readFile } from './file-system'
import { MAX_READ_BYTES } from '@kamin/bridge-host/main/mcp/tools/fs-shared'
import { encodeText } from '@kamin/bridge-host/main/mcp/tools/text-codec'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-page-'))
afterEach(() => { vi.restoreAllMocks(); clearFileCache() })
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

async function page(file: string, offset: number, limit?: number) {
  const handle = await fsp.open(file, 'r')
  const read = vi.spyOn(handle, 'read')
  const open = vi.spyOn(fsp, 'open').mockResolvedValueOnce(handle)
  try {
    const result = await readFile({ file_path: file, offset, limit })
    const bytes = read.mock.calls.reduce((n, args) => n + Number((args as unknown[])[2]), 0)
    return { result, bytes, text: result.content[0]?.text }
  } finally { open.mockRestore(); await handle.close() }
}

it.each(['utf8', 'utf8bom', 'utf16le', 'utf16be'] as const)('resumes %s pages without reading their prefix', async encoding => {
  const file = path.join(dir, encoding)
  const head = ('ж'.repeat(63) + '\r\n').repeat(20000)
  fs.writeFileSync(file, encodeText(head + 'one\r\ntwo\n😀\nlast\n', encoding))
  expect((await page(file, 20001, 2)).text).toBe('20001\tone\n20002\ttwo')
  const repeat = await page(file, 20001, 2)
  expect(repeat.text).toBe('20001\tone\n20002\ttwo')
  expect(repeat.bytes).toBeLessThan(1024)
  const next = await page(file, 20003, 2)
  expect(next.text).toBe('20003\t😀\n20004\tlast')
  expect(next.bytes).toBeLessThan(1024)
  expect((await page(file, 20005, 1)).text).toBe('20005\t')
  expect((await page(file, 20006, 2)).text).toContain('file has 20005 lines')
  expect((await page(file, 1, 1)).text).toBe('1\t' + 'ж'.repeat(63))
})

it.each([1, 10])('rejects a same-size rewrite during a streamed read with limit %i', async limit => {
  const file = path.join(dir, 'changed-' + limit)
  fs.writeFileSync(file, 'old\n' + 'x'.repeat(3 << 20))
  const handle = await fsp.open(file, 'r')
  const before = await handle.stat()
  vi.spyOn(fsp, 'open').mockResolvedValueOnce(handle)
  vi.spyOn(handle, 'stat').mockImplementationOnce(async () => {
    fs.writeFileSync(file, 'new\n' + 'y'.repeat(3 << 20))
    fs.utimesSync(file, 1700000000, 1700000000)
    return before
  })
  const result = await readFile({ file_path: file, limit })
  expect(result.isError).toBe(true)
  expect(result.content[0]?.text).toMatch(/changed during read/i)
  expect((await readFile({ file_path: file, limit: 1 })).content[0]?.text).toBe('1\tnew')
})

it('reuses the last partial page and handles overlapping reads', async () => {
  const file = path.join(dir, 'last')
  fs.writeFileSync(file, 'a'.repeat(3 << 20) + '\nsecond\nthird\nfourth')
  expect((await page(file, 2, 10)).text).toBe('2\tsecond\n3\tthird\n4\tfourth')
  const overlap = await page(file, 3, 1)
  expect(overlap.bytes).toBeLessThan(32)
  expect(overlap.text).toBe('3\tthird')
  expect((await page(file, 4, 5)).text).toBe('4\tfourth')
  clearFileCache()
  expect((await page(file, 4, 5)).bytes).toBeGreaterThan(3 << 20)
})

it('discards positions after invalidation and same-size replacement', async () => {
  const file = path.join(dir, 'replaced')
  const first = 'a'.repeat(3 << 20) + '\nold\nend'
  fs.writeFileSync(file, first)
  await page(file, 2, 1)
  invalidateFileCache(file)
  expect((await page(file, 3, 1)).bytes).toBeGreaterThan(3 << 20)
  const replacement = file + '.new'
  fs.writeFileSync(replacement, 'x\ny\nnew\n'.padEnd(first.length, 'z'))
  const time = fs.statSync(file).mtime
  fs.utimesSync(replacement, time, time)
  fs.renameSync(replacement, file)
  expect((await page(file, 3, 1)).text).toBe('3\tnew')
})

it.each(['utf8', 'utf16be'] as const)('uses only complete %s lines from the last buffer', async encoding => {
  const file = path.join(dir, 'tail-' + encoding)
  const text = 'first\nsecond\nтретья😀\n' + 'z'.repeat(70000) + '\nfifth\n' + 'x'.repeat(3 << 20)
  fs.writeFileSync(file, encodeText(text, encoding))
  await page(file, 1, 1)
  const following = await page(file, 2, 2)
  expect(following.text).toBe('2\tsecond\n3\tтретья😀')
  expect(following.bytes).toBe(0)
  const partial = await page(file, 4, 2)
  expect(partial.text).toBe('4\t' + 'z'.repeat(2000) + '... [truncated]\n5\tfifth')
  expect(partial.bytes).toBeGreaterThan(0)
  fs.writeFileSync(file, encodeText('a\nb\nc\nd\nreplaced\n' + 't'.repeat(3 << 20), encoding))
  expect((await page(file, 5, 1)).text).toBe('5\treplaced')
})

it('never resets the absolute scan ceiling when resuming', async () => {
  const file = path.join(dir, 'ceiling')
  fs.writeFileSync(file, 'x'.repeat(8192) + '\nnext\n')
  fs.truncateSync(file, MAX_READ_BYTES + 1024)
  const fd = fs.openSync(file, 'r+')
  try { fs.writeSync(fd, Buffer.from('\n'), 0, 1, MAX_READ_BYTES + 20) } finally { fs.closeSync(fd) }
  await page(file, 1, 1)
  const far = await page(file, 2, 2)
  expect(far.result.isError).toBe(true)
  expect(far.text).toContain('scan limit')
})

it('reuses the total after an implicit page and preserves absolute line numbers', async () => {
  const file = path.join(dir, 'total')
  fs.writeFileSync(file, 'a\n'.repeat(1_500_000))
  expect((await page(file, 500001)).text).toContain('500001-502000 of 1500001')
  const next = await page(file, 502001)
  expect(next.text).toContain('502001-504000 of 1500001')
  expect(next.bytes).toBeLessThanOrEqual(65536)
})
