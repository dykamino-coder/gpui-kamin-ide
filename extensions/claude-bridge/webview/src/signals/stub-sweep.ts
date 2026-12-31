// Retires stubs whose canonical row never came (an API abort the CLI retried
// under a new message id, a subagent turn whose rows went to another store).
import { retireStubs } from '@kamin/bridge-client/chat-view'
import { transcriptDrops } from './jsonl-diagnostics'
import { pauseStream } from './paused-stream'
import { heldRows, replaceRows, showRows } from './jsonl-store'

const SWEEP_MS = 5_000
let sweeper: ReturnType<typeof setInterval> | null = null
/** Tabs with a stub still streaming (written within the TTL): the only ones
 *  the periodic sweep visits. */
const streamingTabs = new Set<string>()
/** Tabs whose tail stub outlived its stream with text on screen. It stays,
 *  waiting for its canonical row; no timer looks at it again — the tab's next
 *  rows settle it (see settleStalledStubs). */
const stalledTabs = new Set<string>()

/** A stub of the tab was written: its age counts from now. */
export function watchStubs(tabId: string): void {
  streamingTabs.add(tabId)
  sweeper ??= setInterval(sweep, SWEEP_MS)
}

export function forgetStubs(tabId: string): void {
  streamingTabs.delete(tabId)
  stalledTabs.delete(tabId)
}

/** New rows of a tab settle its stalled stub: superseded now, it goes. */
export function settleStalledStubs(tabId: string): void {
  if (stalledTabs.has(tabId) && !streamingTabs.has(tabId)) settle(tabId, Date.now())
}

function sweep(): void {
  const now = Date.now()
  for (const tabId of [...streamingTabs]) settle(tabId, now)
  // Stop the timer once nothing streams — restarts on the next stream.
  if (!streamingTabs.size && sweeper) {
    clearInterval(sweeper)
    sweeper = null
  }
}

function settle(tabId: string, now: number): void {
  // The reason a streamed bubble went is kept for a report of an answer that vanished.
  const { kept, streaming, stalled } = retireStubs(heldRows(tabId), now, (reason, stub) => transcriptDrops.record(tabId, reason, stub))
  // No exit or disconnect event arrived. Reveal the unfinished tail once,
  // when the existing sweep retires this tab from its watch list.
  const finished = !streaming && streamingTabs.delete(tabId)
  if (stalled) stalledTabs.add(tabId)
  else stalledTabs.delete(tabId)
  const tail = finished && stalled ? kept ?? heldRows(tabId) : undefined
  const from = tail?.findIndex(row => row.__streaming) ?? -1
  if (kept) replaceRows(tabId, from < 0 ? kept : kept.map(pauseStream))
  else if (tail && from >= 0) showRows(tabId, tail.map(pauseStream), from)
}
