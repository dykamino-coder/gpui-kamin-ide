import { testDirectorySync } from '../../../test-support/test-directory.mts'
import { afterEach, describe, expect, it } from 'vitest'
import { rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sendTranscriptDownload, streamFileChunks } from './download-backpressure'

// INC-2026-0078: the transcript download used to read the whole file into one
// string first. It now streams bounded byte chunks under the drain gate.

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function file(content: string): { path: string; size: number } {
  const dir = testDirectorySync(join(tmpdir(), 'dl-stream-'))
  dirs.push(dir)
  const path = join(dir, 't.jsonl')
  writeFileSync(path, content)
  return { path, size: Buffer.byteLength(content) }
}

// Здесь проверяется чтение чанков; переходы буфера и дедлайн покрыты отдельно.
// Даже свободный буфер уступает управление через внедрённый sleep(0).
const drain = { limit: 1024, pollMs: 1, timeoutMs: 1000, now: () => 0, sleep: async () => {} }

describe('streamFileChunks', () => {
  it('reassembles exactly, with multi-byte characters split across chunk edges', async () => {
    const text = Array.from({ length: 500 }, (_, i) => `{"t":"é😀中 ${i}"}`).join('\n') + '\n'
    const f = file(text)
    const frames: { chunk: string; sent: number; total: number }[] = []
    const ws = { readyState: 1, bufferedAmount: 0, send: (s: string) => frames.push(JSON.parse(s)) }
    // 61-byte chunks (odd, prime) cut through every kind of character.
    await expect(streamFileChunks(ws, f.path, f.size, 61, drain)).resolves.toBeNull()
    expect(frames.map((x) => x.chunk).join('')).toBe(text)
    expect(frames.at(-1)!.sent).toBe(f.size)
    expect(frames.every((x) => x.total === f.size)).toBe(true)
  })

  it("names every chunk with the client's transfer id", async () => {
    const f = file('y'.repeat(300))
    const frames: { transferId?: string }[] = []
    const ws = { readyState: 1, bufferedAmount: 0, send: (s: string) => frames.push(JSON.parse(s)) }
    await streamFileChunks(ws, f.path, f.size, 100, drain, { transferId: 't-7' })
    expect(frames).toHaveLength(3)
    expect(frames.every((x) => x.transferId === 't-7')).toBe(true)
  })

  it('reports a file that became shorter instead of finishing (audit K1)', async () => {
    const f = file('x'.repeat(10_000))
    let sends = 0
    const ws = {
      readyState: 1,
      bufferedAmount: 0,
      send: () => {
        if (++sends === 1) truncateSync(f.path, 1500)
      },
    }
    await expect(streamFileChunks(ws, f.path, f.size, 1000, drain)).resolves.toBe('truncated')
  })

  it('stops on a closed socket instead of reading on', async () => {
    const f = file('x'.repeat(10_000))
    let sends = 0
    const ws = {
      readyState: 1,
      bufferedAmount: 0,
      send: () => {
        if (++sends === 2) ws.readyState = 3
      },
    }
    await expect(streamFileChunks(ws, f.path, f.size, 1000, drain)).resolves.toBe('closed')
    expect(sends).toBe(2)
  })
})

type Frame = { type: string; transferId?: string; error?: string; total?: number; sent?: number; chunk?: string }

function socket() {
  const frames: Frame[] = []
  return { frames, ws: { readyState: 1, bufferedAmount: 0, send: (s: string) => void frames.push(JSON.parse(s)) } }
}

describe('sendTranscriptDownload (audit K1, K2)', () => {
  const opts = { chunkBytes: 1000, drain }

  it('marks every frame of a transfer with its id and ends with the bytes sent', async () => {
    const f = file('y'.repeat(4_500))
    const { frames, ws } = socket()
    await sendTranscriptDownload(ws, f.path, opts)
    expect(frames.map((x) => x.type)).toEqual([
      'jsonl:download-begin',
      ...Array(5).fill('jsonl:download-chunk'),
      'jsonl:download-end',
    ])
    const id = frames[0]!.transferId
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    expect(frames.every((x) => x.transferId === id)).toBe(true)
    expect(frames.at(-1)).toMatchObject({ total: 4_500, sent: 4_500 })
  })

  it("names the transfer with the client's id when the request carries one", async () => {
    const f = file('v'.repeat(2_500))
    const { frames, ws } = socket()
    await sendTranscriptDownload(ws, f.path, { ...opts, transferId: 'client-7' })
    expect(frames.length).toBeGreaterThan(2)
    expect(frames.every((x) => x.transferId === 'client-7')).toBe(true)
  })

  it('answers a short read with an error naming the bytes received, never download-end', async () => {
    const f = file('z'.repeat(5_000))
    const { frames, ws } = socket()
    const send = ws.send
    ws.send = (s: string) => {
      send(s)
      if (frames.length === 2) truncateSync(f.path, 1200)
    }
    await sendTranscriptDownload(ws, f.path, opts)
    expect(frames.some((x) => x.type === 'jsonl:download-end')).toBe(false)
    expect(frames.at(-1)).toMatchObject({ type: 'jsonl:download-response', transferId: frames[0]!.transferId })
    expect(frames.at(-1)!.error).toMatch(/incomplete.*of 5000 bytes/)
  })

  it('refuses a second download on the same connection before any of its frames', async () => {
    const f = file('w'.repeat(3_000))
    const { frames, ws } = socket()
    const first = sendTranscriptDownload(ws, f.path, opts)
    const second = sendTranscriptDownload(ws, f.path, opts)
    await Promise.all([first, second])
    const ids = new Set(frames.map((x) => x.transferId))
    expect(ids.size).toBe(2)
    const refused = frames.find((x) => x.type === 'jsonl:download-response')!
    expect(refused.error).toMatch(/already in progress/)
    expect(frames.filter((x) => x.transferId === refused.transferId)).toHaveLength(1)
    expect(frames.at(-1)!.type).toBe('jsonl:download-end')
    // After the first one ends, the connection accepts a new download.
    await sendTranscriptDownload(ws, f.path, opts)
    expect(frames.at(-1)!.type).toBe('jsonl:download-end')
  })
})
