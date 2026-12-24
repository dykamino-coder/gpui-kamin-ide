// Retires stubs whose canonical row never came (an API abort the CLI retried
// under a new message id, a subagent turn whose rows went to another store).
import { STREAM_STUB_TTL_MS as STUB_TTL_MS } from '@kamin/bridge-client/transcript'
import type { JsonlEntryData } from '../types/jsonl'
import { transcriptDrops } from './jsonl-diagnostics'
import { heldRows, replaceRows } from './jsonl-store'
import { foldHeldParts, isStub, stubHasContent, stubSuperseded } from './stream-stub'

// Canonical entries arrive within ~100ms–2s of the stream finishing; the TTL is
// comfortably past that, so a stub nobody wrote for that long has lost its stream.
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
  const { kept, streaming, stalled } = sweepTabStubs(tabId, heldRows(tabId), now)
  if (!streaming) streamingTabs.delete(tabId)
  if (stalled) stalledTabs.add(tabId)
  else stalledTabs.delete(tabId)
  if (kept) replaceRows(tabId, kept)
}

/** One tab's stubs at `now`: which still stream, which stalled with text on
 *  screen, and the rows without the orphans (only when one went). */
function sweepTabStubs(tabId: string, entries: readonly JsonlEntryData[], now: number): { kept?: JsonlEntryData[]; streaming: boolean; stalled: boolean } {
  let streaming = false
  let stalled = false
  let kept: JsonlEntryData[] | undefined
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!
    const started = isStub(e) ? e.__streamStartedAt : undefined
    let out: JsonlEntryData | null = e
    if (typeof started === 'number') {
      if (now - started <= STUB_TTL_MS) streaming = true
      // TTL expired. Only a stub that a later turn has SUPERSEDED is a genuine
      // orphan (retry / interrupt). A tail stub that still carries content is
      // kept: its canonical merges when it finally arrives, and until then a
      // shown answer beats a vanished one.
      else if (stubHasContent(e) && !stubSuperseded(entries, i)) stalled = true
      else {
        // #78 telemetry: record WHY a streamed bubble was dropped so the next
        // "streamed then vanished" report is root-caused from the bug-dump.
        transcriptDrops.record(tabId, stubHasContent(e) ? 'orphan-stub-superseded' : 'orphan-stub-empty', e)
        // Canonical rows held under the stub are real transcript rows: they stay.
        out = foldHeldParts(e)
      }
    }
    if (!kept && out !== e) kept = entries.slice(0, i)
    if (kept && out) kept.push(out)
  }
  return { kept, streaming, stalled }
}
