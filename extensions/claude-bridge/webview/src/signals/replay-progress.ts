import { signal } from '@preact/signals'
import { clearTabLoad, failTabLoad, STALLED_REASON, tabLoadFailures } from './tab-load'

// Live percent of a session's historical replay, per tab, while the transcript
// streams from the server (the "15–20s download" on a big session). The server
// sends byte progress per batch; cleared to null at replayComplete. Keyed by
// tab so switching away and back doesn't cross wires.
//
// Kept in its own module rather than in ui.ts: `signals/jsonl.ts` clears it on
// tab wipe, and jsonl.ts is imported by pure-signal unit tests that must not
// transitively pull ui.ts's `@bridge/storage` (which isn't aliased in those
// tests' environment).
export const replayProgressByTab = signal<Map<string, number>>(new Map())

/** A replay that stops without its completion (superseded on the server, or a
 *  session the host no longer follows) held the composer and the header's
 *  'Loading conversations…' for good (NOT-LOADED). Progress that stops for this
 *  long ends as the visible 'did not load' failure with its retry. */
export const REPLAY_STALL_MS = 20_000
const stalls = new Map<string, ReturnType<typeof setTimeout>>()

export function setReplayProgress(tabId: string, pct: number | null): void {
  clearTimeout(stalls.get(tabId))
  stalls.delete(tabId)
  if (pct !== null)
    stalls.set(tabId, setTimeout(() => {
      stalls.delete(tabId)
      setReplayProgress(tabId, null)
      failTabLoad(tabId, STALLED_REASON)
    }, REPLAY_STALL_MS))
  // Progress again after a stall: the history flows, the failure goes.
  if (pct !== null && tabLoadFailures.peek().get(tabId) === STALLED_REASON) clearTabLoad(tabId)
  const cur = replayProgressByTab.value
  const has = cur.has(tabId)
  if (pct === null) {
    if (!has) return
    const next = new Map(cur); next.delete(tabId); replayProgressByTab.value = next
    return
  }
  if (cur.get(tabId) === pct) return
  const next = new Map(cur); next.set(tabId, pct); replayProgressByTab.value = next
}
