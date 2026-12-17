import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { readFile } from './file-system'
import { MAX_READ_BYTES } from '@kamin/bridge-host/main/mcp/tools/fs-shared'
import { encodeText } from '@kamin/bridge-host/main/mcp/tools/text-codec'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'read-pages-'))
afterEach(() => { vi.restoreAllMocks() })
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

it.each(['utf16le', 'utf16be'] as const)('streams %s with aligned LF and a split emoji', async encoding => {
  const file = path.join(dir, encoding)
  // BOM, padding, LF and the high surrogate fill the first 64 KiB.
  const text = 'x'.repeat(32765) + '\n😀\u0a01\u010a\r\nlast\n' + 'я'.repeat(2 << 20)
  fs.writeFileSync(file, encodeText(text, encoding))
  const whole = vi.spyOn(fsp, 'readFile')
  const read = (offset: number, limit: number) => readFile({ file_path: file, offset, limit })
  expect((await read(2, 2)).content[0]?.text).toBe('2\t😀\u0a01\u010a\n3\tlast')
  expect((await read(5, 2)).content[0]?.text).toContain('file has 4 lines')
  expect(whole).not.toHaveBeenCalled()
})

it('rejects a large binary from its prefix without reading it again', async () => {
  const file = path.join(dir, 'binary')
  fs.writeFileSync(file, Buffer.alloc(3 << 20))
  const whole = vi.spyOn(fsp, 'readFile')
  const result = await readFile({ file_path: file, limit: 1 })
  expect(result.isError).toBe(true)
  expect(result.content[0]?.text).toContain('binary')
  expect(whole).not.toHaveBeenCalled()
})

it('honours an explicit page in a large log without allowing an unbounded scan', async () => {
  const file = path.join(dir, 'large')
  fs.writeFileSync(file, 'head\nsecond\n' + 'x'.repeat(8192))
  fs.truncateSync(file, MAX_READ_BYTES + 1)
  const read = (args: Record<string, unknown>) => readFile({ file_path: file, ...args })
  expect((await read({})).isError).toBe(true)
  expect((await read({ offset: 2 })).isError).toBe(true)
  expect((await read({ offset: 2, limit: 1 })).content[0]?.text).toBe('2\tsecond')
  const far = await read({ offset: 4, limit: 1 })
  expect(far.isError).toBe(true)
  expect(far.content[0]?.text).toContain('scan limit')
})
