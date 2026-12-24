// An answer on screen while it streams: a stub that its canonical transcript
// row replaces. These rules decide when a stub may go.
import { isMainChatUserEntry } from '../lib/transcript-roles'
import type { JsonlEntryData } from '../types/jsonl'
import { foldAssistantParts } from './merge-assistant'

/** A canonical row has no `__streaming` mark: a merge strips it. */
export const isStub = (e: JsonlEntryData): boolean => e.__streaming !== undefined

/** Does a stub carry text the user has already seen? An empty stub (block
 *  started, no delta yet) is disposable; a stub with real text/thinking is a
 *  rendered answer we must not erase. */
export function stubHasContent(e: JsonlEntryData, includeThinking = true): boolean {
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
export function stubSuperseded(entries: readonly JsonlEntryData[], i: number): boolean {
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
function startsTurn(e: JsonlEntryData, stub: JsonlEntryData): boolean {
  if (e.type !== 'assistant') return isMainChatUserEntry(e)
  if (e.isSidechain || !e.message?.id || e.message.id === stub.message?.id) return false
  return !e.isApiErrorMessage || !stubHasContent(stub, false)
}

/** Newest CLI timestamp among the canonical rows near the end of the store. */
export function newestCanonicalTs(entries: readonly JsonlEntryData[]): number {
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
export function holdStreamedProse(target: JsonlEntryData, merged: JsonlEntryData): JsonlEntryData {
  if (!isStub(target) || !stubHasContent(target, false) || stubHasContent(merged, false)) return merged
  return { ...target, __assistantParts: merged.__assistantParts, __uuids: merged.__uuids }
}

/** The canonical entry a held stub stands for, built from its held rows. */
export function foldHeldParts(stub: JsonlEntryData): JsonlEntryData | null {
  const parts = stub.__assistantParts
  if (!parts || parts.length === 0) return null
  return foldAssistantParts(parts)
}
