import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, promises as fs, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import '@kamin/bridge-client/node'
import { TranscriptDownload } from '@kamin/bridge-client/host/transcript-download'

let dir: string
let target: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'bridge-export-'))
  target = join(dir, 'existing.jsonl')
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

function setup(timeoutMs = 5000) {
  const sent: any[] = []
  const progress = vi.fn()
  let n = 0
  const download = new TranscriptDownload((msg) => sent.push(msg), progress, {
    timeoutMs, mintId: () => 't' + ++n,
  })
  return { download, sent, progress }
}

it('atomically replaces the chosen file, preserving split UTF-8 and ignoring the remote path', async () => {
  await fs.writeFile(target, 'previous')
  const { download, sent, progress } = setup()
  const result = download.request(target, 'agent-1')
  expect(sent).toEqual([{ type: 'jsonl:download-request', agentId: 'agent-1', transferId: 't1' }])
  download.begin({ transferId: 't1', total: 6 })
  download.chunk({ transferId: 't1', chunk: 'a', sent: 4, total: 6 })
  expect(await fs.readFile(target, 'utf8')).toBe('previous')
  download.chunk({ transferId: 't1', chunk: '🚀z', sent: 6, total: 6 })
  download.end({ transferId: 't1', fileName: 'other.jsonl' })
  expect(await result).toEqual({})
  expect(await fs.readFile(target, 'utf8')).toBe('a🚀z')
  expect(await fs.readdir(dir)).toEqual(['existing.jsonl'])
  expect(progress).toHaveBeenLastCalledWith({ received: 6, total: 6 })
})

it('times out on silence, releases the file and ignores old frames on retry', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { download } = setup(100)
  const first = download.request(target)
  download.begin({ transferId: 't1', total: 10 })
  vi.advanceTimersByTime(90)
  download.chunk({ transferId: 't1', chunk: 'old', sent: 3, total: 10 })
  vi.advanceTimersByTime(100)
  expect((await first).error).toMatch(/No response/)
  expect(await fs.readdir(dir)).toEqual([])
  const second = download.request(target)
  download.chunk({ transferId: 't1', chunk: 'late', sent: 7, total: 10 })
  download.end({ transferId: 't1', fileName: 'old.jsonl' })
  download.response({ transferId: 't2', content: 'new', fileName: 'new.jsonl' })
  expect(await second).toEqual({})
  expect(await fs.readFile(target, 'utf8')).toBe('new')
})

it('allows a slow download that continues to make progress', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { download } = setup(100)
  const result = download.request(target)
  download.begin({ total: 3 })
  for (const sent of [1, 2, 3]) {
    vi.advanceTimersByTime(90)
    download.chunk({ chunk: 'x', sent })
  }
  download.end({ sent: 3, total: 3 })
  expect(await result).toEqual({})
  expect(await fs.readFile(target, 'utf8')).toBe('xxx')
})

it.each(['truncated', 'overrun', 'duplicate', 'gap', 'server', 'disconnect'])('preserves the previous file on %s', async fault => {
  await fs.writeFile(target, 'previous')
  const { download } = setup()
  const result = download.request(target)
  download.begin({ total: 8 })
  download.chunk({ chunk: 'abc', sent: 3 })
  if (fault === 'overrun') download.chunk({ chunk: 'defghi', sent: 9 })
  if (fault === 'duplicate') download.chunk({ chunk: 'abc', sent: 3 })
  if (fault === 'gap') download.chunk({ chunk: 'd', sent: 8 })
  if (fault === 'server') download.response({ error: 'read failed', content: null })
  if (fault === 'disconnect') download.dispose()
  download.end({ total: 8 })
  expect((await result).error).toBeTruthy()
  expect(await fs.readFile(target, 'utf8')).toBe('previous')
  expect(await fs.readdir(dir)).toEqual(['existing.jsonl'])
})

it('resumes the socket when the file buffer drains and after a failed write', async () => {
  const { download } = setup()
  const flow = { pause: vi.fn(), resume: vi.fn() }
  const chunk = 'a'.repeat(2 ** 21)
  const result = download.request(target, undefined, flow)
  download.begin({ total: chunk.length * 2 })
  download.chunk({ chunk, sent: chunk.length })
  expect(flow.pause).toHaveBeenCalledOnce()
  await vi.waitFor(() => expect(flow.resume).toHaveBeenCalledOnce())
  download.chunk({ chunk, sent: chunk.length * 2 })
  download.dispose()
  expect((await result).error).toMatch(/closed/)
  expect(flow.resume).toHaveBeenCalledTimes(2)
  expect(await fs.readdir(dir)).toEqual([])
})

it('reports a failed rename and removes the temporary file', async () => {
  const { download } = setup()
  await fs.mkdir(target)
  const result = download.request(target)
  download.response({ content: 'valid' })
  expect((await result).error).toBeTruthy()
  expect(await fs.readdir(dir)).toEqual(['existing.jsonl'])
  expect((await fs.stat(target)).isDirectory()).toBe(true)
})

it('accepts a legacy server without transfer ids', async () => {
  const { download } = setup()
  const result = download.request(target)
  download.response({ content: 'x', fileName: 'f' })
  expect(await result).toEqual({})
  expect(await fs.readFile(target, 'utf8')).toBe('x')
})

it('refuses concurrent requests and settles the current one on dispose', async () => {
  const { download, sent } = setup()
  const first = download.request(target)
  expect((await download.request(target)).error).toMatch(/already in progress/)
  expect(sent).toHaveLength(1)
  download.dispose()
  expect((await first).error).toMatch(/closed/)
  expect(await fs.readdir(dir)).toEqual([])
})
