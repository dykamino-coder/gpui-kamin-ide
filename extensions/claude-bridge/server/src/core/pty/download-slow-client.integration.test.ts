// INC-2026-0019: a transcript export over a real WebSocket whose reader is slow.
// The server must keep its unsent bytes bounded and its event loop free, the
// saved file must equal the transcript byte for byte, and a connection lost in
// the middle must end the transfer on both sides and leave the old file alone.
import 'reflect-metadata'
import '@kamin/bridge-client/node'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { TranscriptDownload } from '@kamin/bridge-client/host/transcript-download'
import { afterEach, beforeEach, expect, it } from 'vitest'
import WebSocket, { WebSocketServer } from 'ws'
import { sendTranscriptDownload } from './download-backpressure'

const MiB = 1024 * 1024
const LIMIT = 4 * MiB
const CHUNK = MiB
let dir = ''
let server: WebSocketServer
let http: ReturnType<typeof createServer>
let source = ''
/** The most the server had waiting in one socket, and the server's own ends. */
let peak = 0
const settled: Promise<void>[] = []

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inc-0019-'))
  source = path.join(dir, 'transcript.jsonl')
  peak = 0
  http = createServer()
  server = new WebSocketServer({ server: http, perMessageDeflate: false })
  server.on('connection', (ws) => {
    ws.on('error', () => {})
    ws.on('message', (raw) => {
      const { transferId } = JSON.parse(String(raw)) as { transferId: string }
      const watched = {
        get readyState() {
          return ws.readyState
        },
        get bufferedAmount() {
          return ws.bufferedAmount
        },
        send(data: string) {
          ws.send(data)
          peak = Math.max(peak, ws.bufferedAmount)
        },
      }
      const drain = { limit: LIMIT, pollMs: 5, timeoutMs: 20_000 }
      settled.push(sendTranscriptDownload(watched, source, { chunkBytes: CHUNK, drain, transferId }))
    })
  })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
})
afterEach(async () => {
  for (const client of server.clients) client.terminate()
  await Promise.all(settled.splice(0))
  await new Promise((resolve) => server.close(resolve))
  await new Promise((resolve) => http.close(resolve))
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

function writeTranscript(bytes: number): void {
  const row = (i: number) => JSON.stringify({ type: 'user', i, text: 'Привет, 日本語 🚀 '.repeat(800) }) + '\n'
  const fd = fs.openSync(source, 'w')
  try {
    for (let i = 0, written = 0; written < bytes; i++) written += fs.writeSync(fd, row(i))
  } finally {
    fs.closeSync(fd)
  }
}
const digest = (file: string) => createHash('sha256').update(fs.readFileSync(file)).digest('hex')

/** The host's own download over one connection, as SessionTab wires it. */
async function connect() {
  const ws = new WebSocket(`ws://127.0.0.1:${(http.address() as { port: number }).port}`, { perMessageDeflate: false })
  await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject))
  const progress: number[] = []
  const download = new TranscriptDownload(
    (message) => ws.send(JSON.stringify(message)),
    ({ received }) => progress.push(received),
  )
  ws.on('message', (raw) => {
    const frame = JSON.parse(String(raw))
    if (frame.type === 'jsonl:download-begin') download.begin(frame)
    if (frame.type === 'jsonl:download-chunk') download.chunk(frame)
    if (frame.type === 'jsonl:download-end') download.end(frame)
    if (frame.type === 'jsonl:download-response') download.response(frame)
  })
  ws.once('close', () => download.dispose())
  return { ws, download, progress }
}

it('waits for a reader that stops and starts, and delivers every byte', async () => {
  writeTranscript(48 * MiB)
  const target = path.join(dir, 'export.jsonl')
  const { ws, download, progress } = await connect()
  const result = download.request(target)
  let turns = 0
  const ticking = setInterval(() => turns++, 5)
  // Read for a moment, stop for longer: what the kernel holds fills up each time.
  for (let i = 0; i < 6; i++) {
    ws.pause()
    await new Promise((resolve) => setTimeout(resolve, 150))
    ws.resume()
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  expect(await result).toEqual({})
  clearInterval(ticking)
  expect(digest(target)).toBe(digest(source))
  expect(progress).toEqual([...progress].sort((a, b) => a - b))
  expect(progress.at(-1)).toBe(fs.statSync(source).size)
  // Paused for most of the run: the rest of 48 MiB stayed in the file.
  expect(peak).toBeGreaterThan(CHUNK)
  expect(peak).toBeLessThan(LIMIT + 3 * CHUNK)
  expect(turns).toBeGreaterThan(20)
}, 60_000)

it('a connection lost midway keeps the old file; the next connection exports it whole', async () => {
  writeTranscript(48 * MiB)
  const target = path.join(dir, 'export.jsonl')
  fs.writeFileSync(target, 'previous export')
  const lost = await connect()
  const first = lost.download.request(target)
  await expect.poll(() => lost.progress.length, { timeout: 20_000, interval: 1 }).toBeGreaterThan(2)
  lost.ws.terminate()
  expect((await first).error).toBeTruthy()
  // The server stopped too: nothing keeps sending to a socket that is gone.
  await Promise.all(settled)
  expect(fs.readFileSync(target, 'utf8')).toBe('previous export')
  expect(fs.readdirSync(dir).sort()).toEqual(['export.jsonl', 'transcript.jsonl'])

  const again = await connect()
  expect(await again.download.request(target)).toEqual({})
  expect(digest(target)).toBe(digest(source))
}, 60_000)
