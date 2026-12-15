import fs, { type FileHandle } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { readAtMost, readInto, readVersion, readVirtualFile } from '../../../../server/src/shared/bounded-file'
import { readTextCached } from './file-read-cache'

afterEach(() => { vi.restoreAllMocks() })

function shortReads(text: string, after?: () => void) {
  const data = Buffer.from(text)
  return { read: vi.fn(async (out: Buffer, offset: number, length: number, position: number) => {
    after?.()
    const bytesRead = position >= data.length ? 0 :
      data.copy(out, offset, position, position + Math.min(length, 2))
    return { bytesRead }
  }) } as unknown as FileHandle
}

it('fills short reads without exposing unused bytes or overwriting the rest of a reusable buffer', async () => {
  const file = shortReads('abcdefghijkl')
  const scratch = Buffer.alloc(12, 42)
  expect((await readInto(file, scratch, 5, 2)).toString()).toBe('cdefg')
  expect(scratch.toString()).toBe('cdefg*******')
  expect((await readAtMost(file, 20)).toString()).toBe('abcdefghijkl')
  expect(await readVersion(file, 20)).toBeNull()
  expect((await readVersion(file, 0))?.length).toBe(0)
  await expect(readInto(file, scratch, 13, 0)).rejects.toThrow(/capacity/)
})

it('cancels before the first read and during the last chunk', async () => {
  const controller = new AbortController()
  const file = shortReads('abc', () => controller.abort(new Error('stopped')))
  await expect(readAtMost(file, 2, controller.signal)).rejects.toThrow('stopped')
  await expect(readAtMost(file, 2, controller.signal)).rejects.toThrow('stopped')
  expect(file.read).toHaveBeenCalledTimes(1)
})

it('bounds unknown lengths even when the file ends on a chunk boundary', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-unknown-'))
  const file = path.join(dir, 'data')
  try {
    await fs.writeFile(file, Buffer.alloc(65536, 42))
    expect(await readVirtualFile(file, 65536)).toHaveLength(65536)
    await expect(readVirtualFile(file, 65535)).rejects.toThrow(/scan limit/)
  } finally { await fs.rm(dir, { recursive: true, force: true }) }
})

it.skipIf(process.platform !== 'linux')('reads zero-size kernel files again instead of caching stale text', async () => {
  const file = '/proc/uptime'
  expect((await fs.stat(file)).size).toBe(0)
  const open = vi.spyOn(fs, 'open')
  for (let i = 0; i < 2; i++) expect((await readTextCached(file)).content).toMatch(/^\d+\.\d+ /)
  expect(open).toHaveBeenCalledTimes(2)
})
