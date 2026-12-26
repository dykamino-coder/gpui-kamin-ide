// Backpressure for the download of a transcript (INC-2026-0019).
//
// The start, ALL chunks and the end once went through the raw `ws.send` in a
// row: nobody waited for the buffer, looked at `bufferedAmount` or stopped when
// the connection closed. The chunks are small, but a slow client could be above
// the limit of the outgoing buffer already and piled the download on top of the
// session's own traffic.
//
// The usual guarded sender (`sendToClient`) does NOT fit: above the limit it
// DROPS a frame. The stream and the journal are delivered again later, but a
// download is not, so a dropped chunk is a silently broken file. Here nothing is
// lost: it waits until the buffer is empty, and if that does not happen, the
// download ends with an error.

import { sendFrameNow } from './session-wire'
import fsp, { type FileHandle } from 'fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { StringDecoder } from 'string_decoder'
import { registeredTimers } from '../utils/registered-timers'

const { setTimeout } = registeredTimers('core.pty.download-backpressure')

export interface DrainableSocket {
  readonly readyState: number
  readonly bufferedAmount: number
}

export type DrainOutcome = 'ready' | 'closed' | 'timeout'

export interface DrainOptions {
  /** Above this no new chunk is sent. */
  limit: number
  /** The pause between two checks. */
  pollMs: number
  /** How long to wait for the buffer before the connection counts as dead. */
  timeoutMs: number
  /** Replaced in tests, which would wait for real seconds otherwise. */
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

const OPEN = 1

/**
 * Waits for room in the outgoing buffer.
 *
 * `closed`: the connection is closed; `timeout`: the buffer did not empty.
 * After either of them nothing more can be sent, and the caller must stop the
 * download.
 */
export async function waitForDrain(ws: DrainableSocket, opts: DrainOptions): Promise<DrainOutcome> {
  const now = opts.now ?? (() => Date.now())
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const deadline = now() + opts.timeoutMs
  // Let the event loop run BEFORE the first check. With a free buffer the chunks
  // would go in a row again, and the buffer would have no chance to empty: every
  // send happened before a microtask that the first of them had queued.
  await sleep(0)
  for (;;) {
    if (ws.readyState !== OPEN) return 'closed'
    if (ws.bufferedAmount <= opts.limit) return 'ready'
    if (now() >= deadline) return 'timeout'
    await sleep(opts.pollMs)
  }
}

export interface ChunkSocket extends DrainableSocket {
  send(data: string): void
}

/** 'truncated': the file ended before `total` bytes were read. */
export type StreamOutcome = DrainOutcome | 'truncated'

/**
 * Stream `[0, total)` of a file to the socket as `jsonl:download-chunk` frames
 * of at most `chunkBytes` source bytes, waiting for drain before each. Only one
 * chunk is in memory; a UTF-8 character split by a chunk edge is carried over
 * by the decoder. Returns null when every byte was sent, else why it stopped.
 * `extra` fields (the transfer id) go into every frame.
 */
export async function streamFileChunks(
  ws: ChunkSocket,
  file: string | FileHandle,
  total: number,
  chunkBytes: number,
  drain: DrainOptions,
  extra: Record<string, unknown> = {},
  onSent?: (sent: number) => void,
): Promise<StreamOutcome | null> {
  const decoder = new StringDecoder('utf8')
  const fh = typeof file === 'string' ? await fsp.open(file, 'r') : file
  try {
    const buf = Buffer.allocUnsafe(chunkBytes)
    for (let sent = 0; sent < total;) {
      const gate = await waitForDrain(ws, drain)
      if (gate !== 'ready') return gate
      const { bytesRead } = await fh.read(buf, 0, Math.min(chunkBytes, total - sent), sent)
      // A short file is never a complete transfer.
      if (bytesRead === 0) return 'truncated'
      sent += bytesRead
      let chunk = decoder.write(buf.subarray(0, bytesRead))
      if (sent >= total) chunk += decoder.end()
      sendFrameNow(ws, { type: 'jsonl:download-chunk', ...extra, chunk, sent, total })
      onSent?.(sent)
    }
    return null
  } finally {
    if (typeof file === 'string') await fh.close()
  }
}

export interface DownloadOptions {
  /** Files up to this size go in one download-response frame. */
  chunkBytes: number
  drain: DrainOptions
  /** The client's id for this transfer (echoed on every frame); minted when absent. */
  transferId?: string
}

// One transfer per connection: chunks of two transfers would interleave on it.
const transferring = new WeakSet<object>()

/**
 * Send a transcript over the session socket. Every frame names its
 * `transferId`; the byte count comes from the open descriptor, and a file that
 * ends early is an error, never a `download-end`. A second request while one
 * runs on the same connection is refused before any of its frames. Clients
 * that ignore `transferId` keep working: they never see two transfers at once.
 */
export async function sendTranscriptDownload(ws: ChunkSocket, filePath: string, opts: DownloadOptions): Promise<void> {
  const transferId = opts.transferId ?? randomUUID()
  const fail = (error: string) => {
    if (ws.readyState === OPEN)
      sendFrameNow(ws, { type: 'jsonl:download-response', transferId, content: null, fileName: null, error })
  }
  if (transferring.has(ws)) return fail('Another transcript download is already in progress on this connection')
  transferring.add(ws)
  try {
    const fileName = path.basename(filePath)
    const fh = await fsp.open(filePath, 'r')
    try {
      const total = (await fh.stat()).size
      if (total <= opts.chunkBytes) {
        const buf = Buffer.allocUnsafe(total)
        let read = 0
        while (read < total) {
          const { bytesRead } = await fh.read(buf, read, total - read, read)
          if (bytesRead === 0) break
          read += bytesRead
        }
        if (read < total) return fail(incomplete(read, total))
        sendFrameNow(ws, { type: 'jsonl:download-response', transferId, content: buf.toString('utf8'), fileName })
        return
      }
      sendFrameNow(ws, { type: 'jsonl:download-begin', transferId, fileName, total })
      let sent = 0
      const outcome = await streamFileChunks(ws, fh, total, opts.chunkBytes, opts.drain, { transferId }, (n) => {
        sent = n
      })
      if (outcome === null) sendFrameNow(ws, { type: 'jsonl:download-end', transferId, fileName, total, sent })
      else if (outcome === 'truncated') fail(incomplete(sent, total))
      // Never silently: the client must know that the file is not complete.
      else if (outcome === 'timeout') fail('Download aborted: the connection did not drain')
    } finally {
      await fh.close()
    }
  } catch (err) {
    fail(`Failed to read file: ${String(err)}`)
  } finally {
    transferring.delete(ws)
  }
}

const incomplete = (sent: number, total: number) =>
  `Download incomplete: the transcript ended after ${sent} of ${total} bytes`
