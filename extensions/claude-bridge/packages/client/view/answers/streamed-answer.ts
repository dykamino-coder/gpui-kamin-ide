// An answer on screen while it streams: a stub that its canonical transcript
// row replaces. How it grows, and when it may go.
import { appendStreamingText, STREAM_STUB_TTL_MS, type StreamingTextDelta } from '../../session/streaming-delta.js'
import { isMainChatUserEntry } from '../../session/transcript-roles.js'
import type { ChatRow } from '../chat-row.js'
import { carryWindow, findByMsgIdFromTail } from './answer-index.js'
import { assistantParts, hasStreamSteps } from '../thinking-rows.js'
import { answerOf } from './answer-rows.js'

/** A canonical row has no `__streaming` mark: a merge strips it. */
export const isStub = (e: ChatRow): boolean => e.__streaming !== undefined

/** Does a stub carry text the user has already seen? An empty stub (block
 *  started, no delta yet) is disposable; a stub with real text/thinking is a
 *  rendered answer we must not erase. */
export function stubHasContent(e: ChatRow, includeThinking = true): boolean {
  const c = e.message?.content
  if (typeof c === 'string') return c.trim().length > 0
  if (!Array.isArray(c)) return false
  for (const b of c as { type?: string; text?: string; thinking?: string }[]) {
    if (b?.type === 'text' && typeof b.text === 'string' && b.text.trim()) return true
    if (includeThinking && b?.type === 'thinking' && typeof b.thinking === 'string' && b.thinking.trim()) return true
  }
  return false
}

/** A stub is SUPERSEDED once a later entry starts a new turn — a committed
 *  assistant with a different message.id (an API-abort retry) or a user entry.
 *  A superseded stub whose canonical never merged is a true orphan and gets
 *  swept. A stub that is still the tail is simply awaiting its canonical, which
 *  can lag well past the TTL on a busy/marathon session or when the CLI defers
 *  the final flush — erasing THAT is the "answer streamed then vanished" bug. */
export function stubSuperseded(entries: readonly ChatRow[], i: number): boolean {
  const stub = entries[i]!
  for (let j = i + 1; j < entries.length; j++) {
    const e = entries[j]!
    if (!isStub(e) && startsTurn(e, stub)) return true
  }
  // orderEntries sorts every stub after all canonical rows (it has no timestamp
  // or position), so the loop above never sees a successor in a sorted store.
  // A turn the CLI wrote AFTER the stub appeared has a later CLI timestamp than
  // anything the store held then (D6: an aborted attempt under its retry).
  const anchor = stub.__streamAnchorTs
  if (typeof anchor !== 'number') return false
  for (const e of entries) {
    if (isStub(e) || !startsTurn(e, stub)) continue
    const ts = e.timestamp ? Date.parse(e.timestamp) : NaN
    if (ts > anchor) return true
  }
  return false
}

/** A new user turn or another API reply retires an abandoned stream.
 * An error ends a thinking indicator but cannot replace already displayed text. */
function startsTurn(e: ChatRow, stub: ChatRow): boolean {
  if (e.type !== 'assistant') return isMainChatUserEntry(e)
  if (e.isSidechain || !e.message?.id || e.message.id === stub.message?.id) return false
  return !e.isApiErrorMessage || !stubHasContent(stub, false)
}

/** Newest CLI timestamp among the canonical rows near the end of the store. */
function newestCanonicalTs(entries: readonly ChatRow[]): number {
  let max = Number.NEGATIVE_INFINITY
  for (let i = entries.length - 1, seen = 0; i >= 0 && seen < 64; i--) {
    const e = entries[i]!
    if (isStub(e)) continue
    seen++
    const ts = e.timestamp ? Date.parse(e.timestamp) : NaN
    if (ts > max) max = ts
  }
  return max
}

/** D5 / INC-2026-0088: the CLI writes a turn's thinking row before its text
 *  row. Folding that row into the stub replaced the streamed prose with an
 *  empty canonical body until the text row landed. While the canonical rows
 *  carry no text yet, keep the stub on screen and hold them under it; the
 *  first canonical text takes over, byte-exact. */
export function holdStreamedProse(target: ChatRow, merged: ChatRow): ChatRow {
  if (!isStub(target) || !stubHasContent(target, false) || stubHasContent(merged, false)) return merged
  return { ...target, ...(merged.__assistantParts && { __assistantParts: merged.__assistantParts }), ...(merged.__uuids && { __uuids: merged.__uuids }) }
}

/** The canonical entry a held stub stands for, built from its held rows. */
function foldHeldParts(stub: ChatRow): ChatRow | null {
  const parts = stub.__assistantParts
  if (!parts || parts.length === 0) return null
  return answerOf(parts)
}

/** `rows` with a snapshot of a streaming answer, and the first row that changed
 *  (Infinity: it was added after them). Undefined when the answer's canonical row
 *  is here already: a late snapshot must not resurrect the stub. */
export function showSnapshot(rows: readonly ChatRow[], snapshot: ChatRow, now: number): { rows: ChatRow[]; from: number } | undefined {
  const msgId = snapshot.message?.id
  if (!msgId) return undefined
  const index = findByMsgIdFromTail(rows, msgId)
  const prev = rows[index]
  if (prev && !isStub(prev)) return undefined
  // Stamp LAST-ACTIVITY time so retireStubs can retire an orphaned stub — one
  // whose canonical row never arrives (API abort → CLI retries with a new
  // msg_id; or a subagent turn whose canonical goes to the subagent store, not
  // this one). Refresh it on EVERY write (not first-seen): otherwise a long
  // answer is retired WHILE STILL STREAMING — the text vanishes mid-turn and
  // later deltas drop (no stub) until the final snapshot recreates it (#73).
  const stamped: ChatRow = {
    ...snapshot,
    __streamStartedAt: now,
    __streamAnchorTs: prev?.__streamAnchorTs ?? newestCanonicalTs(rows),
    // Canonical rows held under the stub (holdStreamedProse) survive a snapshot.
    ...(prev?.__assistantParts ? { __assistantParts: prev.__assistantParts, __uuids: prev.__uuids } : {}),
  }
  const next = rows.slice()
  if (prev) next[index] = stamped
  else next.push(stamped)
  return { rows: next, from: prev ? index : Infinity }
}

/** Appends text to a streaming answer, in place: `renewStubs` then gives the rows
 *  to show, once for any number of deltas. The snapshot that opens a block always
 *  precedes its deltas, so without a stub or its block the answer is stored
 *  already or not shown: false, and the next snapshot heals it. */
export function growAnswer(rows: readonly ChatRow[], delta: StreamingTextDelta): boolean {
  return appendStreamingText(rows[findByMsgIdFromTail(rows, delta.msgId)], delta)
}

/** Fresh objects ONLY for the stubs whose text grew, so a view renders them
 *  again; every other row — canonical or a stub that did not change — keeps its
 *  object. Undefined when none is on screen. */
export function renewStubs(rows: readonly ChatRow[], msgIds: ReadonlySet<string>, now: number): ChatRow[] | undefined {
  let renewed: ChatRow[] | undefined
  for (const msgId of msgIds) {
    const i = findByMsgIdFromTail(rows, msgId)
    const e = rows[i]
    if (!e?.message || !isStub(e)) continue
    const { content } = e.message
    renewed ??= rows.slice()
    renewed[i] = { ...e, message: { ...e.message, ...(content === undefined ? {} : { content: Array.isArray(content) ? content.slice() : content }) }, __streamStartedAt: now }
    if (Array.isArray(content) && content.length > 1 && !hasStreamSteps(e)) assistantParts(renewed[i]!, e)
  }
  if (renewed) carryWindow(rows, renewed) // same rows, same positions, same keys
  return renewed
}

/** Why a stub went without its canonical row. */
export type RetiredStub = 'orphan-stub-superseded' | 'orphan-stub-empty'

/** The stubs of `rows` at `now`: whether one still streams, whether one stalled
 *  with text on screen, and the rows without the orphans (only when one went).
 *  A stub nobody wrote for STREAM_STUB_TTL_MS has lost its stream: canonical rows
 *  come within a couple of seconds of its end. */
export function retireStubs(
  rows: readonly ChatRow[], now: number, onRetired?: (reason: RetiredStub, stub: ChatRow) => void,
): { kept?: ChatRow[]; streaming: boolean; stalled: boolean } {
  let streaming = false
  let stalled = false
  let kept: ChatRow[] | undefined
  for (let i = 0; i < rows.length; i++) {
    const e = rows[i]!
    const started = isStub(e) ? e.__streamStartedAt : undefined
    let out: ChatRow | null = e
    if (typeof started === 'number') {
      if (now - started <= STREAM_STUB_TTL_MS) streaming = true
      // Only a stub that a later turn has SUPERSEDED is a genuine orphan (retry /
      // interrupt). A tail stub that still carries content is kept: its canonical
      // merges when it finally arrives, and until then a shown answer beats a
      // vanished one.
      else if (stubHasContent(e) && !stubSuperseded(rows, i)) stalled = true
      else {
        onRetired?.(stubHasContent(e) ? 'orphan-stub-superseded' : 'orphan-stub-empty', e)
        // Canonical rows held under the stub are real transcript rows: they stay.
        out = foldHeldParts(e)
      }
    }
    if (!kept && out !== e) kept = rows.slice(0, i)
    if (kept && out) kept.push(out)
  }
  return { ...(kept ? { kept } : {}), streaming, stalled }
}
