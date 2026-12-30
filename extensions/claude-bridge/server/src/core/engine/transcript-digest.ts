// ============================================================================
// Conversation digest: one sidecar file next to a transcript (`<log>.idx`)
// that the server keeps up to date as the log grows, so nothing has to read
// the whole log again.
//
// It holds, each with a pointer into the log (line number, byte offset, entry
// uuid):
//   - every STRIDE-th line start: the line index `from_index` and `tail` seek
//     through (project-sessions/line-index.ts);
//   - every user request, compaction boundary and engine switch, and turn and
//     byte counts per UTC hour: project_session_outline lists them;
//   - checkpoints of the engine-switch handoff digest (handoff.ts TurnDigest):
//     a switch restores the last one and reads only the lines after it, so its
//     cost does not depend on the conversation's length.
//
// The file is append-only JSON lines. A checkpoint names the last line it
// covers (offset, length and a hash of its bytes). On first use in a process
// the newest checkpoint whose line still matches the log is the start point:
// records after it are cut and rebuilt from the log. A torn record (a crash
// mid-write), a torn log tail, a repaired or rewritten log or a reseeded copy
// therefore all resume from the last point that still holds, not from zero; a
// log without a sidecar is built once, in chunks, with the event loop free.
// ============================================================================

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import { warnLog } from '../logging'
import { copyBounded } from '../utils/bounded-copy'
import { registeredTimers } from '../utils/registered-timers'
import { feed, type Digest, type Rec } from './digest-records'
import {
  appendRecords,
  checkpoint,
  digestStats,
  lastLineHolds,
  loadDigest,
  markLastLine,
  sidecarOf,
} from './digest-sidecar'
import { HANDOFF_BUDGET_BYTES } from './handoff'
import { eachLine } from './log-lines'

const { clearTimeout, setTimeout } = registeredTimers('core.engine.transcript-digest')
/** Log bytes between handoff checkpoints: the most a switch re-reads. */
let CHECKPOINT_BYTES = 4 * 1024 * 1024
const CACHE_LIMIT = 32
const APPEND_DELAY_MS = 1_000

const cache = new Map<string, Digest>()
const running = new Map<string, Promise<Digest | null>>()
const timers = new Map<string, NodeJS.Timeout>()

/** Read the log from `d.end` to its last newline, feeding the digest and
 *  appending records (a checkpoint every CHECKPOINT_BYTES). */
async function catchUp(d: Digest, fh: fsp.FileHandle, size: number): Promise<void> {
  const out: Rec[] = []
  const from = d.end
  const tail = await eachLine(fh, from, size, (raw, start) => {
    feed(d, raw, start, out)
    d.lastStart = start
    if (d.end - d.sinceCheckpoint < CHECKPOINT_BYTES) return
    out.push(checkpoint(d, raw))
    return appendRecords(d, out)
  })
  digestStats.bytesParsed += d.end + tail.length - from
  await appendRecords(d, out)
}

/** A checkpoint at the current end, when the last one is far enough behind
 *  that the next process would re-read much (the end of a lazy build). */
async function closeOut(d: Digest, fh: fsp.FileHandle, minBytes: number): Promise<void> {
  if (d.end - d.sinceCheckpoint < minBytes || d.end === 0) return
  const raw = Buffer.allocUnsafe(d.end - d.lastStart - 1)
  await fh.read(raw, 0, raw.length, d.lastStart)
  await appendRecords(d, [checkpoint(d, raw)])
}

async function update(file: string, budget: number, persist: boolean): Promise<Digest | null> {
  let fh: fsp.FileHandle
  try {
    fh = await fsp.open(file, 'r')
  } catch {
    if (persist) forgetDigest(file)
    else cache.delete(file)
    return null
  }
  try {
    const st = await fh.stat()
    const identity = `${st.dev}:${st.ino}:${st.birthtimeMs}`
    let d = cache.get(file)
    if (d && (d.handoff.budget !== budget || (persist && !d.persisted))) d = undefined
    if (d && d.identity === identity && d.size === st.size && d.mtimeMs === st.mtimeMs) return touch(d)
    if (d && !(st.size >= d.end && d.identity === identity && (await lastLineHolds(fh, d)))) d = undefined
    const built = !d
    d ??= await loadDigest(file, fh, st.size, budget, persist)
    const before = d.end
    await catchUp(d, fh, st.size)
    if (d.end !== before) await markLastLine(fh, d)
    await closeOut(d, fh, built ? 1 : CHECKPOINT_BYTES)
    d.identity = identity
    d.size = st.size
    d.mtimeMs = st.mtimeMs
    return touch(d)
  } finally {
    await fh.close()
  }
}

function touch(d: Digest): Digest {
  cache.delete(d.file)
  cache.set(d.file, d)
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!)
  return d
}

/**
 * The digest of a log, brought up to date with it (only the bytes appended
 * since are read). Null when the log does not exist. Calls for one file run
 * one at a time. `persist: false` (the read-only chat tools) never writes:
 * it uses the sidecar as it is and keeps the rest in memory.
 */
export function digestOf(
  file: string,
  budget = HANDOFF_BUDGET_BYTES,
  { persist = true }: { persist?: boolean } = {},
): Promise<Digest | null> {
  const prev = running.get(file) ?? Promise.resolve(null)
  const next = prev
    .catch(() => null)
    .then(() => update(file, budget, persist))
    .catch((err) => {
      warnLog('Conversation digest: update failed', { file, error: String(err) })
      cache.delete(file)
      return null
    })
  running.set(file, next)
  void next.finally(() => {
    if (running.get(file) === next) running.delete(file)
  })
  return next
}

/** Background updates at a time: many chats attached at once (a server
 *  start) build their digests a few at a time, not all together. */
const BACKGROUND_LIMIT = 2
// A waiting read covers all appends until it starts. Once it starts a later
// append can need another read, even while this one is still in flight.
const queued = new Set<string>()
let active = 0
function drain(): void {
  while (active < BACKGROUND_LIMIT && queued.size) {
    const file = queued.values().next().value!
    queued.delete(file)
    active++
    void digestOf(file).finally(() => {
      active--
      drain()
    })
  }
}

/** The log grew: bring its digest along shortly (appends close together are
 *  read in one pass). */
export function noteAppended(file: string): void {
  if (timers.has(file) || queued.has(file)) return
  const t = setTimeout(() => {
    timers.delete(file)
    queued.add(file)
    drain()
  }, APPEND_DELAY_MS)
  t.unref?.()
  timers.set(file, t)
}

/** The log is gone (deleted chat): drop its digest and sidecar. */
export function forgetDigest(file: string): void {
  cache.delete(file)
  queued.delete(file)
  const t = timers.get(file)
  if (t) clearTimeout(t)
  timers.delete(file)
  try {
    fs.rmSync(sidecarOf(file), { force: true })
  } catch {
    /* already gone */
  }
}

/** A log that starts as a byte copy of another (first switch): its sidecar
 *  starts as a copy too, and is checked against the copy on first use. */
export async function copyDigest(from: string, to: string): Promise<void> {
  try {
    await copyBounded(sidecarOf(from), sidecarOf(to))
  } catch {
    /* none yet: built on first use */
  }
}

/** Tests: checkpoints closer together. */
export function setCheckpointBytesForTests(n: number): void {
  CHECKPOINT_BYTES = n
}

/** Tests: forget every digest in memory (as a server restart would). */
export function resetDigestsForTests(): void {
  cache.clear()
  running.clear()
  for (const t of timers.values()) clearTimeout(t)
  timers.clear()
  queued.clear()
  digestStats.builds = 0
  digestStats.resumes = 0
  digestStats.bytesParsed = 0
  digestStats.recordsWritten = 0
}
