import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { matchFile, walkFallback } from './grep-fallback-walk'

let dir: string
let file: string
beforeEach(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'grep-blocks-'))
  file = path.join(dir, 'input.txt')
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fsp.rm(dir, { recursive: true, force: true })
})

it.each(['node_modules', 'generated', 'сборка'])('keeps an ordinary file named %s when excluding directory contents', async (name) => {
  const nested = path.join(dir, 'project')
  await fsp.mkdir(nested)
  const keep = path.join(nested, name)
  await fsp.writeFile(keep, 'hit')
  await fsp.mkdir(path.join(dir, name))
  await fsp.writeFile(path.join(dir, name, 'ignored.txt'), 'hit')
  const result = await walkFallback(/hit/, dir, 'files_with_matches', 20, 5000, [`!**/${name}/**`])
  expect(result).toEqual({ results: [keep], timedOut: false })
})

it('stops reading and closes the file once the requested content is known', async () => {
  await fsp.writeFile(file, 'hit\n'.repeat(128 * 1024))
  const handle = await fsp.open(file)
  const read = vi.spyOn(handle, 'read')
  const close = vi.spyOn(handle, 'close')
  vi.spyOn(fsp, 'open').mockResolvedValueOnce(handle)
  const result = await matchFile(/hit/g, file, 'content', true, false, 3)
  expect(result?.lines).toEqual(['1:hit', '2:hit', '3:hit'])
  expect(read).toHaveBeenCalledTimes(1)
  expect(close).toHaveBeenCalledOnce()
})

it('preserves UTF-8, CRLF and line numbers across block boundaries', async () => {
  const block = 64 * 1024
  const bytes = Buffer.concat([
    Buffer.alloc(block - 3, 32), Buffer.from('\n\n🙂\n'),
    Buffer.alloc(block - 5, 32), Buffer.from('\r\nend'),
  ])
  expect(bytes[block - 1]).toBe(0xf0)
  expect(bytes[2 * block - 1]).toBe(13)
  await fsp.writeFile(file, bytes)
  const result = await matchFile(/^🙂$|^end$|^ +$|^$/g, file, 'content', true, false, 0)
  expect(result?.lines).toEqual(['1:[Omitted long matching line]', '2:', '3:🙂', '4:[Omitted long matching line]', '5:end'])
})

it('checks the entire binary prefix before returning an early match', async () => {
  const bytes = Buffer.alloc(128 * 1024, 32)
  bytes.write('hit\n')
  bytes[8191] = 0
  await fsp.writeFile(file, bytes)
  expect(await matchFile(/hit/g, file, 'files_with_matches', false, false, 1)).toBeNull()
})

it('stops before the next block and closes the handle when the request is aborted', async () => {
  await fsp.writeFile(file, 'miss\n'.repeat(64 * 1024))
  const handle = await fsp.open(file)
  const read = vi.spyOn(handle, 'read')
  const close = vi.spyOn(handle, 'close')
  vi.spyOn(fsp, 'open').mockResolvedValueOnce(handle)
  const controller = new AbortController()
  const regex = /needle/g
  vi.spyOn(regex, 'test').mockImplementationOnce(() => {
    controller.abort(new Error('caller cancelled'))
    return false
  })
  await expect(matchFile(regex, file, 'count', true, false, 0, controller.signal)).rejects.toThrow('caller cancelled')
  expect(read).toHaveBeenCalledTimes(1)
  expect(close).toHaveBeenCalledOnce()
})

it('uses the file size for small reads and still inspects the prefix if the file grows', async () => {
  await fsp.writeFile(file, 'hit\n')
  const handle = await fsp.open(file)
  const read = vi.spyOn(handle, 'read')
  vi.spyOn(fsp, 'open').mockResolvedValueOnce(handle)
  expect((await matchFile(/hit/g, file, 'content', false, false, 1))?.lines).toEqual(['hit'])
  const [buffer] = read.mock.calls[0]!
  expect(buffer).toHaveProperty('length', 5)

  const growing = await fsp.open(file)
  const originalStat = await growing.stat()
  vi.spyOn(growing, 'stat').mockImplementationOnce(async () => {
    await fsp.appendFile(file, Buffer.from([10, 0]))
    return originalStat
  })
  vi.mocked(fsp.open).mockResolvedValueOnce(growing)
  expect(await matchFile(/hit/g, file, 'files_with_matches', false, false, 1)).toBeNull()
})
