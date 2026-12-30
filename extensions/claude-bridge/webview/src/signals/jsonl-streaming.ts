// Answers as they stream: whole snapshots and the text appended between them.
import { answerIndex, growAnswer, isStub, renewStubs, showSnapshot } from '@kamin/bridge-client/chat-view'
import { appendStreamingText, type StreamingTextDelta } from '@kamin/bridge-client/transcript'
import type { JsonlEntryData } from '../types/jsonl'
import { heldConversation } from './archived-view'
import { noteCompactionStream } from './compaction'
import { setGeneratingImage } from './image-generation'
import { heldRows, jsonlEntriesByTab, seenRows, showRows } from './jsonl-store'
import { watchStubs } from './stub-sweep'

const MAX_STOPPED = 100

// Only a local pause can be undone by a delta. A final snapshot has no such marker.
const pausedBlock = Symbol('paused streaming block')
type Paused = JsonlEntryData & { [pausedBlock]?: number | undefined }

// Freeze only the interrupted tab. Canonical rows still reconcile normally.
const stoppedAnswers = new Map<string, Set<string>>()

// A disconnected page keeps the words but nobody is typing. Leave the
// snapshot replaceable: a reattached live engine can resume the same id.
export function pauseStreamingForTab(tabId: string): void {
  const held = heldConversation(tabId)
  const rows = held?.window ?? heldRows(tabId)
  const pause = (row: JsonlEntryData): Paused => ({
    ...row, [pausedBlock]: row.__streamingActiveBlock, __streaming: false, __streamingActiveBlock: undefined,
  })
  if (held) {
    for (const row of rows) {
      const id = row.message?.id
      if (row.__streaming && id && !held.streams.has(id)) held.stream(id, pause(row))
    }
    for (const [id, row] of held.streams) if (row.__streaming) held.stream(id, pause(row))
    return
  }
  const from = rows.findIndex(row => row.__streaming)
  if (from < 0) return
  dropGrownStubs(tabId)
  showRows(tabId, rows.map(row => row.__streaming ? pause(row) : row), from)
}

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
  else showStream(tabId, entry)
}

/** Shows a snapshot. One held under an archived view was accepted before a
 *  possible Stop there, so the caller decides whether a stopped answer may show. */
export function showStream(tabId: string, entry: JsonlEntryData): void {
  const shown = showSnapshot(heldRows(tabId), entry, Date.now())
  if (!shown) return
  // A snapshot can change the block count: always a change of shape.
  showRows(tabId, shown.rows, shown.from)
  watchStubs(tabId)
  if (entry.uuid) seenRows(tabId).uuids.add(entry.uuid)
}

// A reconnect can continue without a fresh snapshot. Validate the block
// and offset before showing a cursor or replacing the paused row.
function resume(tabId: string, row: Paused | undefined, delta: StreamingTextDelta): void {
  if (!row || !(pausedBlock in row)) return
  const { [pausedBlock]: active, ...rest } = row
  const entry = { ...rest, __streaming: true, __streamingActiveBlock: active }
  if (appendStreamingText(entry, delta)) applyStreamingEntry(tabId, entry)
}

/** Apply an incremental text/thinking append to an answer on screen (protocol>=1). */
export function applyStreamingDelta(tabId: string, d: StreamingTextDelta): void {
  if (isStopped(tabId, d.msgId)) return
  const held = heldConversation(tabId)
  if (held) {
    // Prefer the latest snapshot, falling back to a turn already in flight
    // when the archive opened. Never redraw the archive for a live delta.
    const stub = held.streams.get(d.msgId) ?? held.window[answerIndex(held.window).get(d.msgId) ?? -1]
    if (stub && appendStreamingText(stub, d)) stub.__streamStartedAt = Date.now()
    else resume(tabId, stub, d)
    return
  }
  const rows = heldRows(tabId)
  if (!growAnswer(rows, d)) return resume(tabId, rows[answerIndex(rows).get(d.msgId) ?? -1], d)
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
    const rows = renewStubs(heldRows(tabId), msgIds, Date.now())
    if (!rows) continue
    next.set(tabId, rows)
    changed = true
    watchStubs(tabId)
  }
  grownStubs.clear()
  // The text grew, the shape did not: no structure version changes.
  if (changed) jsonlEntriesByTab.value = next
}

/** The rows were wiped: nothing of them waits for a frame. */
export function dropGrownStubs(tabId: string): void {
  grownStubs.delete(tabId)
}

export function forgetStreaming(tabId: string): void {
  stoppedAnswers.delete(tabId)
}
