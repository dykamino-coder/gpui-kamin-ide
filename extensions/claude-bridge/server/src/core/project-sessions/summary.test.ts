import { testDirectory } from '../../../test-support/test-directory.mts'
import fsp from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { COUNT_SLICE_BYTES, SUMMARY_BYTES, summarize } from './summary'

const dirs: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const d of dirs.splice(0)) await fsp.rm(d, { recursive: true, force: true })
})

it('counts bounded slices once under concurrent requests, then reads only the appended delta', async () => {
  const dir = await testDirectory(join(tmpdir(), 'summary-cursor-'))
  dirs.push(dir)
  const file = join(dir, 'conv.jsonl')
  const line =
    JSON.stringify({ type: 'user', timestamp: '2026-01-01T00:00:00Z', message: { content: 'x'.repeat(1000) } }) + '\n'
  await fsp.writeFile(file, line.repeat(1200))
  const st = await fsp.stat(file)
  expect((await summarize(file, st)).lines).toBeNull()
  const open = vi.spyOn(fsp, 'open')
  await Promise.all(Array.from({ length: 10 }, () => summarize(file, st)))
  expect(open).toHaveBeenCalledTimes(1)
  let result = await summarize(file, st)
  for (let i = 0; result.lines === null && i < Math.ceil(st.size / COUNT_SLICE_BYTES); i++)
    result = await summarize(file, st)
  expect(result.lines).toBe(1200)
  open.mockClear()
  expect((await summarize(file, st)).lines).toBe(1200)
  expect(open).not.toHaveBeenCalled()
  await fsp.appendFile(file, line)
  expect((await summarize(file, await fsp.stat(file))).lines).toBe(1201)
})

it('invalidates summaries on same-size rewrites and file replacement', async () => {
  const dir = await testDirectory(join(tmpdir(), 'summary-rewrite-'))
  dirs.push(dir)
  const file = join(dir, 'conv.jsonl')
  const row = (text: string) => JSON.stringify({ type: 'user', message: { content: text } }) + '\n'
  await fsp.writeFile(file, row('before'))
  const st = await fsp.stat(file)
  expect((await summarize(file, st)).title).toBe('before')
  await fsp.writeFile(file, row('after!'))
  await fsp.utimes(file, new Date(), new Date(st.mtimeMs + 2000))
  expect((await summarize(file, await fsp.stat(file))).title).toBe('after!')
  await fsp.rename(file, join(dir, 'old.jsonl'))
  await fsp.writeFile(file, row('newest'))
  expect((await summarize(file, await fsp.stat(file))).title).toBe('newest')
})

it('reads a short transcript just once for metadata and counts including an unterminated line', async () => {
  const dir = await testDirectory(join(tmpdir(), 'summary-once-'))
  dirs.push(dir)
  const file = join(dir, 'conv.jsonl')
  await fsp.writeFile(file, '{"type":"custom-title","customTitle":"sample"}\n{}')
  const fh = await fsp.open(file, 'r')
  const read = vi.spyOn(fh, 'read')
  vi.spyOn(fsp, 'open').mockResolvedValueOnce(fh)
  expect(await summarize(file, await fh.stat())).toMatchObject({ lines: 2, title: 'sample' })
  expect(read).toHaveBeenCalledTimes(1)
})

it.each([1, 2])('retains a complete last row right at the tail boundary with %i preceding windows', async (n) => {
  const dir = await testDirectory(join(tmpdir(), 'summary-boundary-'))
  dirs.push(dir)
  const file = join(dir, 'conv.jsonl')
  const last = '{"type":"custom-title","customTitle":"boundary"}'.padEnd(SUMMARY_BYTES - 1) + '\n'
  await fsp.writeFile(file, 'x'.repeat(n * SUMMARY_BYTES - 1) + '\n' + last)
  const summary = await summarize(file, await fsp.stat(file))
  expect(summary.title).toBe('boundary')
  expect(summary.lines).toBe(n === 1 ? 2 : null)
})

it('shares temporary errors only until the read settles and retries on the same snapshot', async () => {
  const dir = await testDirectory(join(tmpdir(), 'summary-retry-'))
  dirs.push(dir)
  const file = join(dir, 'conv.jsonl')
  await fsp.writeFile(file, '{}\n')
  const st = await fsp.stat(file)
  const open = vi.spyOn(fsp, 'open').mockRejectedValueOnce(new Error('busy'))
  const reads = await Promise.allSettled([summarize(file, st), summarize(file, st)])
  expect(reads.map((r) => r.status)).toEqual(['rejected', 'rejected'])
  expect((await summarize(file, st)).lines).toBe(1)
  expect(open).toHaveBeenCalledTimes(2)
})

it('keeps the latest summary when the previous snapshot finishes last', async () => {
  const dir = await testDirectory(join(tmpdir(), 'summary-race-'))
  dirs.push(dir)
  const file = join(dir, 'conv.jsonl')
  await fsp.writeFile(file, '{}\n')
  const old = await fsp.open(file, 'r')
  const previous = await old.stat()
  await fsp.rename(file, join(dir, 'old.jsonl'))
  await fsp.writeFile(file, '{}\n{}\n')
  const current = await fsp.stat(file)
  let resume!: () => void
  const gate = new Promise<void>((resolve) => {
    resume = resolve
  })
  const open = vi.spyOn(fsp, 'open').mockImplementationOnce(async () => {
    await gate
    return old
  })
  const slow = summarize(file, previous)
  const fast = summarize(file, current)
  try {
    expect((await fast).lines).toBe(2)
  } finally {
    resume()
  }
  expect((await slow).lines).toBe(1)
  expect((await summarize(file, current)).lines).toBe(2)
  expect(open).toHaveBeenCalledTimes(2)
})
