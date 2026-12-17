import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { walkFallback } from './grep-fallback-walk'
import { resetWalkRoutingForTests } from '@kamin/bridge-host/main/mcp/tools/local-search/walk'

let dir: string
beforeEach(async () => {
  dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'fallback-route-'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  resetWalkRoutingForTests()
  await fsp.rm(dir, { recursive: true, force: true })
})

it('ranks literal paths like the streaming walk without opening excluded or denied files', async () => {
  const hidden = path.join(dir, '.hidden')
  const allowed = path.join(dir, 'сборка')
  const denied = path.join(dir, 'secret')
  for (const name of ['sub/сборка/hit', 'node_modules/pkg/hit', '.git/hit', 'sub/.git', 'secret', '.hidden', 'сборка']) {
    const file = path.join(dir, name)
    await fsp.mkdir(path.dirname(file), { recursive: true })
    await fsp.writeFile(file, 'До\r\nСтРоКа\n')
  }
  await fsp.utimes(allowed, 1000, 1000)
  await fsp.writeFile(path.join(dir, 'binary'), Buffer.concat([Buffer.from('строка'), Buffer.alloc(1)]))
  const deny = (file: string) => file === denied
  const globs = ['!**/сборка/**']
  const open = vi.spyOn(fs, 'openSync')
  const expected = [hidden, allowed]
  const controller = new AbortController()
  vi.spyOn(performance, 'now').mockReturnValue(10)
  const bounded = await walkFallback(/строка/gi, dir, 'files_with_matches', 2, 5000, globs, true, controller.signal, deny)
  expect(bounded.results).toEqual(expected)
  expect(open.mock.calls.map(([p]) => p).sort()).toEqual([...expected, path.join(dir, 'binary')].sort())
  const streamed = await walkFallback(/(?:строка)/gi, dir, 'files_with_matches', 2, 5000, globs, true, controller.signal, deny)
  expect(streamed.results).toEqual(expected)
})

it('discards tentative matches and avoids a second bounded attempt after a budget overrun', async () => {
  const names = [path.join(dir, 'a'), path.join(dir, 'b')]
  for (const file of names) await fsp.writeFile(file, 'hit')
  const open = vi.spyOn(fs, 'openSync')
  let now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const re = /hit/g
  vi.spyOn(re, 'test').mockImplementation(() => {
    now += 100
    return true
  })
  for (let i = 0; i < 2; i++) {
    const result = await walkFallback(re, dir, 'files_with_matches', 0, 5000)
    expect(result.results.sort()).toEqual(names)
    expect(open).toHaveBeenCalledTimes(1)
  }
})

it('closes the handle and propagates cancellation during the bounded walk', async () => {
  await fsp.writeFile(path.join(dir, 'a'), 'hit')
  const controller = new AbortController()
  const close = vi.spyOn(fs, 'closeSync')
  const regex = /hit/
  vi.spyOn(performance, 'now').mockReturnValue(10)
  vi.spyOn(regex, 'test').mockImplementation(() => {
    controller.abort(new Error('cancel bounded walk'))
    return true
  })
  await expect(walkFallback(regex, dir, 'files_with_matches', 0, 5000, [], true, controller.signal))
    .rejects.toThrow('cancel bounded walk')
  expect(close).toHaveBeenCalledOnce()
})

it('checks the wall clock during the final synchronous read before the timeout callback runs', async () => {
  await fsp.writeFile(path.join(dir, 'a'), 'hit')
  const re = /hit/g
  let now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  vi.spyOn(re, 'test').mockImplementation(() => {
    now = 1001
    return true
  })
  expect(await walkFallback(re, dir, 'files_with_matches', 1, 1000)).toEqual({ results: [], timedOut: true })
})

it.each(['fast', 'medium', 'slow probe', 'slow read', 'large file', 'cancel'])('slices a literal stream with %s', async (mode) => {
  const names = Array.from({ length: 14 }, (_, i) => path.join(dir, i + '.txt'))
  const length = mode === 'large file' ? 256 * 1024 : mode === 'medium' ? 65536 : 0
  for (const file of names) await fsp.writeFile(file, 'x'.repeat(length) + 'hit')
  const controller = new AbortController()
  let now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const open = vi.spyOn(fsp, 'open')
  const direct = vi.spyOn(fs, 'openSync')
  const re = /hit/g
  const test = re.test.bind(re)
  vi.spyOn(re, 'test').mockImplementation(line => {
    if (mode === 'slow probe') now += 5
    if (direct.mock.calls.length === 1) {
      if (mode === 'slow read') now += 3
      if (mode === 'cancel') {
        now += 1
        setImmediate(() => controller.abort(new Error('stop between slices')))
      }
    }
    return test(line)
  })
  const run = walkFallback(re, dir, 'files_with_matches', 0, 5000, ['*.txt'], true, controller.signal)
  if (mode === 'cancel') await expect(run).rejects.toThrow('stop between slices')
  else expect((await run).results.sort()).toEqual(names.sort())
  const fast = mode === 'fast' || mode === 'medium'
  expect(direct).toHaveBeenCalledTimes(fast ? 6 : mode === 'slow probe' ? 0 : 1)
  expect(open).toHaveBeenCalledTimes(fast || mode === 'cancel' ? 8 : mode === 'slow read' ? 13 : 14)
})

it('limits literal decoding to exact matches and never scans old buffer contents', async () => {
  const large = path.join(dir, 'a.txt')
  await fsp.writeFile(large, 'я'.repeat(80000) + 'контроль')
  await fsp.writeFile(path.join(dir, 'b.txt'), 'x')
  await fsp.writeFile(path.join(dir, 'c.txt'), '\0контроль')
  const pattern = /контроль/g
  const test = vi.spyOn(pattern, 'test')
  vi.spyOn(performance, 'now').mockReturnValue(10)
  const hits = await walkFallback(pattern, dir, 'files_with_matches', 0, 5000)
  expect(hits.results).toEqual([large])
  expect(test.mock.calls).toEqual([['контроль']])
})

it.each([false, true])('rechecks fast storage after a stall without polling slow storage forever (persistent: %s)', async persistent => {
  const names = Array.from({ length: 160 }, (_, i) => path.join(dir, i + '.txt'))
  await Promise.all(names.map(file => fsp.writeFile(file, 'hit')))
  let now = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const direct = vi.spyOn(fs, 'openSync')
  const regex = /hit/g
  let reads = 0
  vi.spyOn(regex, 'test').mockImplementation(() => {
    reads++
    if (persistent || reads === 5) now += 5
    return true
  })
  const result = await walkFallback(regex, dir, 'files_with_matches', 0, 5000, ['*.txt'])
  expect(result.results.sort()).toEqual(names.sort())
  expect(result.timedOut).toBe(false)
  if (persistent) expect(direct).not.toHaveBeenCalled()
  else expect(direct.mock.calls.length).toBeGreaterThan(80)
})
