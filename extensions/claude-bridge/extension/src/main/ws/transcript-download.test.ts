// One transcript download at a time, named by its transfer id: frames of an
// earlier transfer (one that timed out) never reach a later one, a transfer
// larger than one string can hold fails cleanly, and nothing is kept after it
// ends either way.
import { afterEach, expect, it, vi } from 'vitest'
import { TranscriptDownload } from './transcript-download'

afterEach(() => { vi.useRealTimers() })

function setup(options: { timeoutMs?: number; maxChars?: number } = {}) {
  const sent: any[] = []
  const progress = vi.fn()
  let n = 0
  const download = new TranscriptDownload((msg) => sent.push(msg), progress, {
    timeoutMs: options.timeoutMs ?? 1000, maxChars: options.maxChars ?? 1000, mintId: () => `t${++n}`,
  })
  return { download, sent, progress }
}

it('asks with a transfer id and assembles the chunks of that transfer', async () => {
  const { download, sent, progress } = setup()
  const result = download.request('agent-1')
  expect(sent).toEqual([{ type: 'jsonl:download-request', agentId: 'agent-1', transferId: 't1' }])
  download.begin({ transferId: 't1', total: 6 })
  download.chunk({ transferId: 't1', chunk: 'abc', sent: 3, total: 6 })
  download.chunk({ transferId: 't1', chunk: 'def', sent: 6, total: 6 })
  download.end({ transferId: 't1', fileName: 'conv.jsonl' })
  expect(await result).toEqual({ content: 'abcdef', fileName: 'conv.jsonl' })
  expect(progress).toHaveBeenLastCalledWith({ received: 6, total: 6 })
})

it('a timed-out transfer leaves nothing behind and its late frames never reach the next one', async () => {
  vi.useFakeTimers()
  const { download } = setup({ timeoutMs: 100 })
  const first = download.request()
  download.begin({ transferId: 't1', total: 10 })
  download.chunk({ transferId: 't1', chunk: 'old', sent: 3, total: 10 })
  vi.advanceTimersByTime(100)
  expect((await first).error).toMatch(/No response/)
  expect(download.heldChars).toBe(0)
  const second = download.request()
  download.chunk({ transferId: 't1', chunk: 'late', sent: 7, total: 10 })
  download.end({ transferId: 't1', fileName: 'old.jsonl' })
  download.response({ transferId: 't2', content: 'new', fileName: 'new.jsonl' })
  expect(await second).toEqual({ content: 'new', fileName: 'new.jsonl' })
})

it('a transfer larger than one download can hold fails and drops what it received', async () => {
  const { download } = setup({ maxChars: 5 })
  const result = download.request()
  download.begin({ transferId: 't1', total: 8 })
  download.chunk({ transferId: 't1', chunk: 'abcd', sent: 4, total: 8 })
  download.chunk({ transferId: 't1', chunk: 'efgh', sent: 8, total: 8 })
  const r = await result
  expect(r.content).toBeNull()
  expect(r.error).toMatch(/too large/)
  expect(download.heldChars).toBe(0)
})

it('a server that sends no transfer id is still served', async () => {
  const { download } = setup()
  const result = download.request()
  download.response({ content: 'x', fileName: 'f' })
  expect(await result).toEqual({ content: 'x', fileName: 'f' })
})

it('a second request while one runs is refused, and dispose settles the running one', async () => {
  const { download, sent } = setup()
  const first = download.request()
  expect((await download.request()).error).toMatch(/already in progress/)
  expect(sent).toHaveLength(1)
  download.dispose()
  expect((await first).error).toMatch(/closed/)
})
