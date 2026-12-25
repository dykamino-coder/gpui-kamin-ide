// Answers as they stream: whole snapshots and the text appended between them.
import { appendStreamingText, type StreamingTextDelta } from '@kamin/bridge-client/transcript'
import type { JsonlEntryData } from '../types/jsonl'
import { answerIndex, carryWindow, findByMsgIdFromTail } from './answer-index'
import { heldConversation } from './archived-view'
import { noteCompactionStream } from './compaction'
import { setGeneratingImage } from './image-generation'
import { heldRows, jsonlEntriesByTab, seenRows, showRows } from './jsonl-store'
import { isStub, newestCanonicalTs } from './stream-stub'
import { watchStubs } from './stub-sweep'

const MAX_STOPPED = 100

// Freeze only the interrupted tab. Canonical rows still reconcile normally.
const stoppedAnswers = new Map<string, Set<string>>()

export function abortStreamingForTab(tabId: string): void {
  const stopped = stoppedAnswers.get(tabId) ?? new Set<string>()
  const held = heldConversation(tabId)
  for (const e of held?.window ?? heldRows(tabId)) if (isStub(e) && e.message?.id) stopped.add(e.message.id)
  for (const id of held?.streams.keys() ?? []) stopped.add(id)
  while (stopped.size > MAX_STOPPED) stopped.delete(stopped.values().next().value!)
  if (stopped.size) stoppedAnswers.set(tabId, stopped)
}

const isStopped = (tabId: string, msgId: string) => stoppedAnswers.get(tabId)?.has(msgId) === true

export function applyStreamingEntry(tabId: string, entry: JsonlEntryData): void {
  if (entry.__imageGeneration) return setGeneratingImage(tabId, entry.__streaming === true)
  if (noteCompactionStream(tabId, entry)) return // a status, not an answer
  const msgId = entry.message?.id
  if (!msgId || isStopped(tabId, msgId)) return
  const held = heldConversation(tabId)
  if (held) held.stream(msgId, entry)
  else showStream(tabId, entry, msgId)
}

/** Shows a snapshot. One held under an archived view was accepted before a
 *  possible Stop there, so the caller decides whether a stopped answer may show. */
export function showStream(tabId: string, entry: JsonlEntryData, msgId: string): void {
  const rows = heldRows(tabId)
  const idx = findByMsgIdFromTail(rows, msgId)
  const prev = rows[idx]
  // Canonical always wins: once the watcher delivered the real entry
  // (`__streaming` stripped by mergeAssistantEntry), a late throttle flush of
  // the proxy stub must NOT resurrect it — the next watcher merge saw the
  // stub marker, reset the content base and wiped the already-merged blocks
  // (their uuids are burned in the seen-set, so they never came back).
  if (prev && !isStub(prev)) return
  // Stamp LAST-ACTIVITY time so the TTL sweep can retire an orphaned stub — one
  // whose canonical JSONL entry never arrives (API abort → CLI retries with a
  // new msg_id; or a subagent turn whose canonical goes to the subagent store,
  // not this one). Refresh it on EVERY write (not first-seen): otherwise a long
  // answer that streams past STUB_TTL_MS is swept WHILE STILL STREAMING — the
  // text vanishes mid-turn and later deltas drop (no stub) until the final
  // snapshot recreates it (#73). A truly orphaned stub stops being written and
  // ages out normally.
  const stamped: JsonlEntryData = {
    ...entry,
    __streamStartedAt: Date.now(),
    __streamAnchorTs: prev?.__streamAnchorTs ?? newestCanonicalTs(rows),
    // Canonical rows held under the stub (holdStreamedProse) survive a snapshot.
    ...(prev?.__assistantParts ? { __assistantParts: prev.__assistantParts, __uuids: prev.__uuids } : {}),
  }
  const next = rows.slice()
  if (prev) next[idx] = stamped
  else next.push(stamped)
  // A snapshot can change the block count: always a change of shape.
  showRows(tabId, next, prev ? idx : Infinity)
  watchStubs(tabId)
  if (entry.uuid) seenRows(tabId).uuids.add(entry.uuid)
}

/** Apply an incremental text/thinking append to an existing streaming stub
 *  (protocol>=1). The opening boundary snapshot (content_block_start) always
 *  precedes a block's deltas, so a missing stub or missing block means the
 *  entry was already canonicalized (watcher won) or suppressed (side-quest /
 *  thinking filter) — drop the delta; the next boundary snapshot self-heals. */
export function applyStreamingDelta(tabId: string, d: StreamingTextDelta): void {
  if (isStopped(tabId, d.msgId)) return
  const held = heldConversation(tabId)
  if (held) {
    // Prefer the latest snapshot, falling back to a turn already in flight
    // when the archive opened. Never redraw the archive for a live delta.
    const stub = held.streams.get(d.msgId) ?? held.window[answerIndex(held.window).get(d.msgId) ?? -1]
    if (stub && appendStreamingText(stub, d)) stub.__streamStartedAt = Date.now()
    return
  }
  const rows = heldRows(tabId)
  if (!appendStreamingText(rows[findByMsgIdFromTail(rows, d.msgId)], d)) return
  let grown = grownStubs.get(tabId)
  if (!grown) grownStubs.set(tabId, (grown = new Set()))
  grown.add(d.msgId)
  scheduleFlush()
}

// Coalesce streaming-delta signal writes to ONE per animation frame. Deltas
// fire ~30x/sec; a signal write per delta re-ran the JsonlViewer's O(N)
// merge/group/chainUuids memos + a reconcile each time. The block text is
// mutated in place at once (cheap) and one snapshot with new refs is flushed
// per frame, so a burst of deltas costs one re-render instead of N.
/** Tab → the stubs (message ids) whose text grew since the last flush. */
const grownStubs = new Map<string, Set<string>>()
let flushTimer: ReturnType<typeof setTimeout> | null = null
let flushFrame: ReturnType<typeof requestAnimationFrame> | null = null
const rafAvailable = typeof requestAnimationFrame === 'function'

function scheduleFlush(): void {
  if (flushTimer !== null) return
  // Hidden windows can receive every delta while Chrome suspends their rAF.
  // Publish without waiting for a frame; either path cancels the other.
  flushTimer = setTimeout(flush, rafAvailable ? 50 : 16)
  if (rafAvailable) flushFrame = requestAnimationFrame(flush)
}

function flush(): void {
  if (flushTimer !== null) clearTimeout(flushTimer)
  if (flushFrame !== null) cancelAnimationFrame(flushFrame)
  flushTimer = null
  flushFrame = null
  const next = new Map(jsonlEntriesByTab.peek())
  let changed = false
  for (const [tabId, msgIds] of grownStubs) {
    const rows = renewStubs(heldRows(tabId), msgIds)
    if (!rows) continue
    next.set(tabId, rows)
    changed = true
    watchStubs(tabId)
  }
  grownStubs.clear()
  // The text grew, the shape did not: no structure version changes.
  if (changed) jsonlEntriesByTab.value = next
}

/** Fresh refs ONLY for the stubs whose text grew, so Preact re-renders them;
 *  every other row — canonical or a stub that did not change — keeps its object. */
function renewStubs(rows: readonly JsonlEntryData[], msgIds: ReadonlySet<string>): JsonlEntryData[] | undefined {
  let renewed: JsonlEntryData[] | undefined
  for (const msgId of msgIds) {
    const i = findByMsgIdFromTail(rows, msgId)
    const e = rows[i]
    if (!e?.message || !isStub(e)) continue
    const { content } = e.message
    renewed ??= rows.slice()
    renewed[i] = {
      ...e,
      message: { ...e.message, content: Array.isArray(content) ? content.slice() : content },
      __streamStartedAt: Date.now(),
    }
  }
  if (renewed) carryWindow(rows, renewed) // same rows, same positions, same keys
  return renewed
}

/** The rows were wiped: nothing of them waits for a frame. */
export function dropGrownStubs(tabId: string): void {
  grownStubs.delete(tabId)
}

export function forgetStreaming(tabId: string): void {
  stoppedAnswers.delete(tabId)
}
