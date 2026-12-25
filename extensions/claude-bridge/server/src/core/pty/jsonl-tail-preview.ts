import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { isTranscriptRecord } from '../../shared/jsonl-record'
import { REPLAY_BACKPRESSURE_RETRY_MS } from './jsonl-delivery'
import { readRange } from './jsonl-lines'
import { normalizeOutcome, reserveOrds, type Tagged } from './jsonl-replay'
import { delay, type TranscriptOutput } from './transcript-output'

const PREVIEW_BYTES = 512 * 1024
const PREVIEW_MAX_RECORDS = 200
// How many times the tail preview re-offers itself while the client's socket is
// not yet attached (a fresh resume attaches within a second or two).
const PREVIEW_SEND_ATTEMPTS = 12

/** Paint the newest turns BEFORE the full parse.
 *
 *  The full replay is two streaming passes over the whole transcript; the user
 *  only ever looks at the tail first, and the tail is a bounded read: seek
 *  near the end, parse a few hundred records, send.
 *
 *  Safety, since the authoritative pass re-sends these same records:
 *   - Only records WITH a uuid are previewed. The client dedups those by
 *     uuid, so the second delivery is a no-op. A uuid-less row (system/tool)
 *     is deduped by `_ord` alone, and the two passes number `_ord`
 *     differently — previewing one would duplicate it on screen.
 *   - `_ord` here is `base + byte offset`, and the whole file's range of them
 *     is reserved, so the authoritative pass's `_ord`s cannot collide with a
 *     preview value (a collision would make the client's `_ord` dedup drop a
 *     DIFFERENT, unsent record).
 *   - `_pos`/`_posEnd` are exact byte offsets, so a mirrored preview record
 *     is as valid as the authoritative one.
 *   - Stats hooks are deliberately NOT fired: the full pass counts these
 *     records, and firing here would double them. */
export async function sendTailPreview(
  output: Pick<TranscriptOutput, 'send' | 'writable'>,
  filePath: string,
  size: number,
  live: () => boolean,
  signal: AbortSignal,
): Promise<void> {
  // Below the window the full parse is already fast; a preview would only add
  // a redundant delivery.
  if (size <= PREVIEW_BYTES) return

  const start = size - PREVIEW_BYTES
  const buf = await readRange(filePath, start, size)
  if (!live()) return

  // The window almost certainly cuts through a record; its bytes belong to a
  // line we cannot parse, so skip to the first newline. Framing is on bytes,
  // so a multi-byte character can never be split.
  const firstNl = buf.indexOf(0x0a)
  if (firstNl === -1) return

  const base = reserveOrds(size + 1)
  const out: JsonlEntry[] = []
  for (let a = firstNl + 1; a < buf.length;) {
    const nl = buf.indexOf(0x0a, a)
    if (nl === -1) break // torn last line — the full pass decides about it
    const thisLineStart = start + a
    const lineEnd = start + nl + 1
    const text = buf.toString('utf8', a, nl)
    a = nl + 1
    if (!text.trim()) continue
    let parsed: JsonlEntry
    try {
      parsed = JSON.parse(text) as JsonlEntry
    } catch {
      continue
    }
    if (!isTranscriptRecord(parsed)) continue
    if (!parsed.uuid) continue
    const tagged = parsed as Tagged
    tagged._pos = thisLineStart
    tagged._posEnd = lineEnd
    tagged._ord = base + thisLineStart
    out.push(parsed)
  }
  const tail = out.slice(-PREVIEW_MAX_RECORDS)
  if (tail.length === 0) return

  // Deliver it, don't just fire it: right after a resume the client's socket
  // is often not attached yet. Retry a bounded number of times.
  for (let attempt = 0; attempt < PREVIEW_SEND_ATTEMPTS; attempt++) {
    if (!live() || signal.aborted) return
    if (output.writable && !output.writable()) {
      await delay(REPLAY_BACKPRESSURE_RETRY_MS)
      continue
    }
    const r = normalizeOutcome(output.send(tail, true))
    if (r === 'sent' || r === 'oversized') return
    await delay(REPLAY_BACKPRESSURE_RETRY_MS)
  }
}
