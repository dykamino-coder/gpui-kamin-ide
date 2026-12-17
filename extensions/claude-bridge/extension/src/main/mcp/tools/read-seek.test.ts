import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { clearFileCache } from '@kamin/bridge-host/main/utils/file-read-cache'
import { readFile } from './file-system'
import { lineWindow } from '@kamin/bridge-host/main/mcp/tools/read-range'

it('seeks forward and backward across uneven UTF-16 lines and the final LF', () => {
  const rows = Array.from({ length: 4400 }, (_, i) => i % 7 ? '漢😀 ' + i + '\r' : '')
  rows.push('')
  const source = { content: rows.join('\n'), binary: false, encoding: 'utf8' as const }
  for (const offset of [512, 4096, 513, 1023, 1024, 4401, 8999, 4399, 4400, 0, 511]) {
    const view = lineWindow(source, offset, 3)
    expect(view.lines).toEqual(rows.slice(offset, offset + 3))
    expect(view.total()).toBe(rows.length)
    expect(view.more).toBe(offset + 3 < rows.length)
  }
})

afterEach(() => {
  vi.restoreAllMocks()
  clearFileCache()
})

it.each(['x', 'ü'])('opens a 1–2 MiB source once for distinct deep pages (%s)', async char => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-pages-'))
  try {
    const file = path.join(dir, 'lines')
    const read = async (offset: number) => (await readFile({ file_path: file, offset, limit: 1 })).content[0]?.text
    await fs.writeFile(file, (char + 'abc\n').repeat(320000))
    const disk = vi.spyOn(fs, 'open')
    for (const n of [320000, 513, 1024, 512, 319999, 1]) expect(await read(n)).toBe(n + '\t' + char + 'abc')
    expect(await read(320001)).toBe('320001\t')
    expect(await read(320002)).toContain('file has 320001 lines')
    expect(disk).toHaveBeenCalledTimes(1)
    const stat = await fs.stat(file)
    await fs.writeFile(file + '.new', ('a\n' + char + 'b\n').repeat(320000))
    await fs.utimes(file + '.new', stat.mtime, stat.mtime)
    await fs.rename(file + '.new', file)
    expect(await read(320000)).toBe('320000\t' + char + 'b')
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
