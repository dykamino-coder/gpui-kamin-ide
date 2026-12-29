import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { clearFileCache, invalidateFileCache, readTextCached } from '../../utils/file-read-cache'
import { editFile, readFile, writeFile } from './file-system'

let dir: string
let file: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-file-'))
  file = path.join(dir, 'data.txt')
})
afterEach(async () => {
  vi.restoreAllMocks()
  clearFileCache()
  await fs.rm(dir, { recursive: true, force: true })
})

const edit = (before: string, after: string) =>
  editFile({ file_path: file, old_string: before, new_string: after })

it('shares a cold disk read across different simultaneous ranges', async () => {
  await fs.writeFile(file, 'a\nb\nc\nd\n')
  const disk = vi.spyOn(fs, 'open')
  const metadata = vi.spyOn(fs, 'stat')
  const rows = await Promise.all(Array.from({ length: 8 }, (_, i) =>
    readFile({ file_path: file, offset: i % 4 + 1, limit: 1 })))
  expect(rows.map(r => r.content[0]?.text)).toEqual(['1\ta', '2\tb', '3\tc', '4\td', '1\ta', '2\tb', '3\tc', '4\td'])
  expect(disk).toHaveBeenCalledTimes(1)
  expect(metadata).toHaveBeenCalledTimes(1)
  await readFile({ file_path: file })
  expect(metadata).toHaveBeenCalledTimes(2)
})

it('checks each new revision after Read, Edit, Write and external replacement of the same size', async () => {
  const read = async () => (await readFile({ file_path: file, limit: 1 }, { fileOwner: 'test' })).content[0]?.text
  await fs.writeFile(file, 'one')
  expect(await read()).toBe('1\tone')
  expect((await edit('one', 'two')).isError).toBeFalsy()
  expect(await read()).toBe('1\ttwo')
  expect((await writeFile({ file_path: file, content: 'six' }, { fileOwner: 'test' })).isError).toBeFalsy()
  expect(await read()).toBe('1\tsix')
  const { mtime } = await fs.stat(file)
  await fs.writeFile(file + '.new', 'ten')
  await fs.utimes(file + '.new', mtime, mtime)
  await fs.rename(file + '.new', file)
  expect(await read()).toBe('1\tten')
})

it('does not join a stat that already observed the old file', async () => {
  await fs.writeFile(file, 'old')
  const stat = await fs.stat(file)
  const read = () => readFile({ file_path: file })
  expect((await read()).content[0]?.text).toBe('1\told')
  let entered!: () => void
  const started = new Promise<void>(resolve => { entered = resolve })
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const lookup = vi.spyOn(fs, 'stat').mockImplementationOnce(async () => {
    entered()
    await gate
    return stat
  })
  const earlier = read()
  await started
  await fs.writeFile(file, 'replacement')
  const later = read()
  release()
  const [, latest] = await Promise.all([earlier, later])
  expect(latest.content[0]?.text).toBe('1\treplacement')
  expect(lookup).toHaveBeenCalledTimes(2)
})

it('does not reuse a failed lookup when the path appears', async () => {
  const read = () => readFile({ file_path: file })
  expect((await Promise.all([read(), read()])).every(r => r.isError)).toBe(true)
  await fs.writeFile(file, 'now')
  expect((await read()).content[0]?.text).toBe('1\tnow')
})

it('does not let a late read restore invalidated content', async () => {
  await fs.writeFile(file, 'old')
  const stat = await fs.stat(file)
  let resolve!: (bytes: Buffer<ArrayBuffer>) => void
  const late = new Promise<Buffer<ArrayBuffer>>(done => { resolve = done })
  const first = readTextCached(file, stat, () => late)
  invalidateFileCache(file)
  await fs.writeFile(file, 'new')
  expect((await readTextCached(file)).content).toBe('new')
  resolve(Buffer.from('old'))
  expect((await first).content).toBe('old')
  expect((await readTextCached(file)).content).toBe('new')
})

it('does not cache replacement bytes under the previous revision', async () => {
  await fs.writeFile(file, 'old')
  const previous = await fs.stat(file)
  await fs.rename(file, file + '.old')
  await fs.writeFile(file, 'new')
  await expect(readTextCached(file, previous)).rejects.toThrow(/changed/)
  expect((await readTextCached(file)).content).toBe('new')
})

it('retries after a failed disk read', async () => {
  await fs.writeFile(file, 'ok')
  vi.spyOn(fs, 'open').mockRejectedValueOnce(new Error('unavailable'))
  expect((await readFile({ file_path: file })).isError).toBe(true)
  expect((await readFile({ file_path: file })).content[0]?.text).toBe('1\tok')
})

it.each(['', '\uFEFF'])('preserves bytes outside a literal UTF-8 change, BOM %j', async bom => {
  const prefix = bom + '😃\r\n'
  const tail = '\r\n' + '漢'.repeat(100_000)
  await fs.writeFile(file, prefix + 'старое' + tail)
  for (const [a, b] of [['старое', 'новое!'], ['новое!', '$&'], ['$&', '⭐ longer']]) {
    expect((await edit(a!, b!)).isError).toBeFalsy()
    expect(await fs.readFile(file, 'utf8')).toBe(prefix + b + tail)
  }
})

it('does not silently re-encode an invalid UTF-8 tail', async () => {
  const bytes = Buffer.from([97, 98, 99, 10, 0xff])
  await fs.writeFile(file, bytes)
  expect((await edit('abc', 'ABC')).isError).toBe(true)
  expect(await fs.readFile(file)).toEqual(bytes)
})

it('does not overwrite a file changed between lookup and edit', async () => {
  await fs.writeFile(file, 'old')
  const before = await fs.stat(file)
  vi.spyOn(fs, 'stat').mockImplementationOnce(async () => {
    await fs.writeFile(file, 'old plus external edits')
    return before
  })
  expect((await edit('old', 'changed')).isError).toBe(true)
  expect(await fs.readFile(file, 'utf8')).toBe('old plus external edits')
})

it('does not guess UTF-8 on failed Write encoding detection', async () => {
  const bytes = Buffer.from('\uFEFForiginal', 'utf16le')
  await fs.writeFile(file, bytes)
  vi.spyOn(fs, 'open').mockRejectedValueOnce(Object.assign(new Error('locked'), { code: 'EBUSY' }))
  expect((await writeFile({ file_path: file, content: 'new' })).isError).toBe(true)
  expect(await fs.readFile(file)).toEqual(bytes)
})

it('keeps cached range responses independent and includes implicit limit semantics', async () => {
  await fs.writeFile(file, 'a\n'.repeat(2050))
  const read = (limit?: number) => readFile({ file_path: file, limit })
  const result = await read()
  expect(result.content[0]?.text).toContain('Showing lines')
  result.content[0]!.text = 'consumer mutation'
  expect((await read()).content[0]?.text).toContain('Showing lines')
  expect((await read(2000)).content[0]?.text).not.toContain('Showing lines')
  expect((await read(1)).content[0]?.text).toBe('1\ta')
  await editFile({ file_path: file, old_string: 'a', new_string: 'b', replace_all: true })
  expect((await read(1)).content[0]?.text).toBe('1\tb')
})

it('does not interpret an unpaired surrogate as a literal replacement character', async () => {
  await fs.writeFile(file, 'before \uFFFD after')
  expect((await edit('\uD800', 'oops')).isError).toBe(true)
  expect(await fs.readFile(file, 'utf8')).toBe('before \uFFFD after')
})

it('preserves UTF-16BE in multiline changes and truncates an empty result', async () => {
  const be = (s: string) => Buffer.from('\uFEFF' + s, 'utf16le').swap16()
  await fs.writeFile(file, be('a\r\nb\r\nc'))
  expect((await edit('a\nb', 'x\ny')).isError).toBeFalsy()
  expect(await fs.readFile(file)).toEqual(be('x\r\ny\r\nc'))
  expect((await edit('x\ny\nc', '')).isError).toBeFalsy()
  expect(await fs.readFile(file)).toEqual(be(''))
})

it('preserves ambiguity errors and non-overlapping replacement semantics', async () => {
  await fs.writeFile(file, 'aaaaa')
  expect((await edit('aa', 'bb')).content[0]?.text).toContain('Found 2 matches')
  await editFile({ file_path: file, old_string: 'aa', new_string: '$&', replace_all: true })
  expect(await fs.readFile(file, 'utf8')).toBe('$&$&a')
})

it('writes only the changed bytes for a single equal-width edit, including short writes', async () => {
  await fs.writeFile(file, 'prefix 1234 tail')
  const handle = await fs.open(file, 'r+')
  vi.spyOn(fs, 'open').mockResolvedValueOnce(handle)
  const write = handle.write.bind(handle)
  const positions: number[] = []
  Object.defineProperty(handle, 'write', {
    value: (bytes: Buffer, from: number, size: number, position: number) => {
      positions.push(position)
      return write(bytes, from, Math.min(size, 2), position)
    },
  })
  expect((await edit('1234', '5678')).isError).toBeFalsy()
  expect(positions).toEqual([7, 9])
  expect(await fs.readFile(file, 'utf8')).toBe('prefix 5678 tail')
})

it('does not truncate the original file if the first write makes no progress', async () => {
  await fs.writeFile(file, 'unchanged')
  await readFile({ file_path: file }, { fileOwner: 'test' })
  const handle = await fs.open(file, 'r+')
  vi.spyOn(fs, 'open').mockResolvedValueOnce(handle)
  Object.defineProperty(handle, 'write', { value: async () => ({ bytesWritten: 0 }) })
  expect((await writeFile({ file_path: file, content: 'x' }, { fileOwner: 'test' })).isError).toBe(true)
  expect(await fs.readFile(file, 'utf8')).toBe('unchanged')
})

it('rechecks the destination after reading and before committing an edit', async () => {
  await fs.writeFile(file, 'first')
  const original = await fs.stat(file)
  const stat = fs.stat.bind(fs)
  vi.spyOn(fs, 'stat').mockResolvedValueOnce(original).mockImplementationOnce(async () => {
    await fs.writeFile(file, 'external')
    return stat(file)
  })
  expect((await edit('first', 'bad')).isError).toBe(true)
  expect(await fs.readFile(file, 'utf8')).toBe('external')
})

it('creates missing directories and preserves byte counts when rewriting or emptying a file', async () => {
  const file_path = path.join(dir, 'nested', 'new.txt')
  for (const content of ['маркер', '🎯', '']) {
    const result = await writeFile({ file_path, content }, { fileOwner: 'test' })
    expect(result.content[0]?.text).toContain('Successfully wrote ' + Buffer.byteLength(content) + ' bytes')
    expect(await fs.readFile(file_path, 'utf8')).toBe(content)
  }
})
