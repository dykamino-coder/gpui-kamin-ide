import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { matchFile } from '@kamin/bridge-host/main/mcp/tools/grep-fallback-file'
import { walkFallback } from './grep-fallback-walk'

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

it.each([false, true])('bounds ranked reads and closes every handle (cancel: %s)', async (cancel) => {
  const files = Array.from({ length: 13 }, (_, i) => path.join(dir, i + '.txt'))
  for (const [i, name] of files.entries()) {
    await fsp.writeFile(name, 'hit')
    await fsp.utimes(name, 1000, 1000 + i)
  }
  const open = fsp.open.bind(fsp)
  let active = 0
  let peak = 0
  vi.spyOn(fsp, 'open').mockImplementation(async (...args) => {
    peak = Math.max(peak, ++active)
    const handle = await open(...args)
    const close = handle.close.bind(handle)
    vi.spyOn(handle, 'close').mockImplementation(async () => {
      await close()
      active--
    })
    return handle
  })
  const controller = new AbortController()
  const regex = /hit/
  if (cancel) vi.spyOn(regex, 'test').mockImplementationOnce(() => {
    controller.abort(new Error('cancelled'))
    return true
  })
  const walk = walkFallback(regex, dir, 'files_with_matches', 2, 5000, ['*.txt'], true, controller.signal)
  if (cancel) await expect(walk).rejects.toThrow('cancelled')
  else expect(await walk).toEqual({ results: files.slice(-2).reverse(), timedOut: false })
  expect(peak).toBeGreaterThan(1)
  expect(peak).toBeLessThanOrEqual(4)
  expect(active).toBe(0)
})

it('finishes one long line before continuing another beyond its prefetched block', async () => {
  const open = fsp.open.bind(fsp)
  const events: string[] = []
  for (let i = 0; i < 4; i++) await fsp.writeFile(path.join(dir, i + '.txt'), 'x'.repeat(128 * 1024) + 'hit')
  vi.spyOn(fsp, 'open').mockImplementation(async (...args) => {
    const handle = await open(...args)
    const read = vi.spyOn(handle, 'read')
    const close = handle.close.bind(handle)
    vi.spyOn(handle, 'close').mockImplementation(async () => {
      await close()
      expect(read.mock.calls.length).toBeGreaterThan(1)
      events.push('close')
    })
    return handle
  })
  const regex = /hit$/
  const test = regex.test.bind(regex)
  vi.spyOn(regex, 'test').mockImplementation(line => {
    events.push('match')
    return test(line)
  })
  const walk = await walkFallback(regex, dir, 'files_with_matches', 4, 5000)
  expect(walk.results).toHaveLength(4)
  expect(events).toEqual(Array(4).fill(['match', 'close']).flat())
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

it.each([
  { globs: ['!**/cache/**', '**/keep.ts'], paths: ['cache/keep.ts', 'keep.ts'] },
  { globs: ['**/keep.ts', '!**/cache/**'], paths: ['keep.ts'] },
  { globs: ['!**/drop.ts', '**/*.ts'], paths: ['cache/deep/keep.ts', 'cache/drop.ts', 'cache/keep.ts', 'keep.ts'] },
])('uses the last matching glob on both files and parent directories: $globs', async ({ globs, paths }) => {
  await fsp.mkdir(path.join(dir, 'cache/deep'), { recursive: true })
  for (const name of ['cache/deep/keep.ts', 'cache/drop.ts', 'cache/keep.ts', 'keep.ts']) {
    await fsp.writeFile(path.join(dir, name), 'hit')
  }
  const result = await walkFallback(/hit/, dir, 'files_with_matches', 20, 5000, globs)
  expect(result.results.sort()).toEqual(paths.map((p) => path.join(dir, p)).sort())
})

it('honors directory-only exclusions and counts UTF-8 bytes in ordered globs', async () => {
  await fsp.mkdir(path.join(dir, 'cache'))
  for (const name of ['é.ts', 'ét.ts', 'cache/ab.ts']) await fsp.writeFile(path.join(dir, name), 'hit')
  const result = await walkFallback(/hit/, dir, 'files_with_matches', 20, 5000, ['!**/cache/', '**/??.ts'])
  expect(result.results).toEqual([path.join(dir, 'é.ts')])
})

it('keeps fallback brace syntax when a later include overrides an exclusion', async () => {
  await fsp.writeFile(file, 'hit')
  await fsp.writeFile(path.join(dir, 'other.js'), 'hit')
  const result = await walkFallback(/hit/, dir, 'files_with_matches', 20, 5000, ['!*.txt', '*.{md,{ts,txt}}'])
  expect(result.results).toEqual([file])
})

it.each(['selected/hit.ts', 'selected/**/*.ts'])('skips unrelated directories for an ordered inclusion %s', async (glob) => {
  const selected = path.join(dir, 'selected')
  const unrelated = path.join(dir, 'unrelated')
  await fsp.mkdir(selected)
  await fsp.mkdir(unrelated)
  await fsp.writeFile(path.join(selected, 'hit.ts'), 'hit')
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
  const reads = vi.spyOn(fs, 'readdir')
  const result = await walkFallback(/hit/, dir, 'files_with_matches', 20, 5000, ['!**/old.ts', glob])
  expect(result.results).toEqual([path.join(selected, 'hit.ts')])
  expect(reads.mock.calls.map(([name]) => path.resolve(String(name)))).not.toContain(unrelated)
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

it('scans literal file names in bounded blocks even without a line break', async () => {
  const pattern = /TRACKER_NOT_LOADED/g
  const test = pattern.test.bind(pattern)
  let peak = 0
  vi.spyOn(pattern, 'test').mockImplementation(text => {
    peak = Math.max(peak, text.length)
    return test(text)
  })
  const block = 256 * 1024
  await fsp.writeFile(file, 'x'.repeat(block - 2) + pattern.source)
  const match = () => matchFile(pattern, file, 'files_with_matches', false, true, 20)
  expect((await match())?.lines).toEqual([file])
  expect(peak).toBeLessThanOrEqual(block + pattern.source.length - 1)
  await fsp.writeFile(file, 'x'.repeat(block - 7) + 'TRACKER\n_NOT_LOADED')
  expect(await match()).toBeNull()
})

it('preserves split UTF-8 and counts matching lines independently of the file-name shortcut', async () => {
  const prefix = 'x'.repeat(256 * 1024 - 3)
  await fsp.writeFile(file, prefix + 'пример\n')
  const re = /пример/g
  expect((await matchFile(re, file, 'files_with_matches', false, true, 1))?.lines).toEqual([file])
  expect((await matchFile(/ПРИМЕР/gi, file, 'files_with_matches', false, true, 1))?.lines).toEqual([file])
  await fsp.appendFile(file, 'пример\n')
  expect((await matchFile(re, file, 'count', false, false, 0))?.lines).toEqual(['2'])
  expect((await matchFile(/пример$/g, file, 'content', true, false, 0))?.lines.at(-1)).toBe('2:пример')
})

it('reports traversed directories with no matching file and stops queued reads on cancellation', async () => {
  await fsp.mkdir(path.join(dir, 'sub', 'child'), { recursive: true })
  await fsp.mkdir(path.join(dir, 'node_modules'))
  const progress = vi.fn()
  const walk = (signal?: AbortSignal) =>
    walkFallback(/needle/, dir, 'files_with_matches', 20, 5000, ['*.ts'], true, signal, null, false, progress)
  expect(await walk()).toEqual({ results: [], timedOut: false })
  expect(progress.mock.calls).toEqual([[], [], []])
  const controller = new AbortController()
  const reads = vi.spyOn(fs, 'readdir')
  progress.mockImplementationOnce(() => controller.abort(new Error('stop listing')))
  await expect(walk(controller.signal)).rejects.toThrow('stop listing')
  expect(reads).toHaveBeenCalledOnce()
})
