// Pure model behind the command API: the state SHAPE, the quiescence key and
// entry flattening — no signal imports.
//
// Kept apart from `command-state.ts` (which reads live signals) on purpose: the
// signal tree transitively pulls `@bridge/storage`, which the repo-wide vitest
// config does not alias, so a test importing it fails to load there. Same reason
// `signals/replay-progress` lives in its own module.

import type { ConnectionRefusal, ConnectionState } from '@kamin/bridge-contracts/types'

export interface BridgeState {
  /** Live transport of the active tab, or null before the tab is registered. */
  connectionStatus: ConnectionState['status'] | null
  retryAttempt?: number
  nextRetryAt?: number
  refusal?: ConnectionRefusal
  transportFailure?: ConnectionState['transportFailure']
  /** A stored conversation requires an explicit recovery choice. */
  resumeNotFound?: boolean
  activeTabId: string | null
  /** What the viewer is actually SHOWING. Differing from `activeTabId` means the
   *  cover is up and the composer refuses to send. */
  boundTabId: string | null
  mcpLoading: boolean
  promptReady: boolean
  /** A turn is in flight (the activity spinner). */
  working: boolean
  /** Non-null only while history is downloading. */
  replayPct: number | null
  entryCount: number
  segmentCount: number
  activeSegment: number
  /** Viewing an archived (out-of-window) compact segment rather than the live tail. */
  archived: boolean
  /** The view is mid-rebuild: history streaming, tab not yet bound, or MCP still
   *  connecting. Reads of `entries()`/`segments()` are NOT trustworthy here. */
  settling: boolean
  /** The "Compacting conversation…" state is on screen. */
  compacting: boolean
  /** Commands must wait for replay, pending delivery, a turn, compaction or the prompt. */
  busy: boolean
  /** Messages shown as waiting: the queue widget plus every "Queued" card. */
  queued: number
}

/** Nothing can be sent while the view rebuilds, a turn runs, the CLI compacts
 *  (its spinner is not the turn's), or the prompt is not up. */
export function busyOf(s: Pick<BridgeState, 'settling' | 'working' | 'compacting' | 'promptReady'>): boolean {
  return s.settling || s.working || s.compacting || !s.promptReady
}

/** A submission state the chat captions "Queued" (SubmissionBadge): the engine
 *  does not have the message yet and nothing is sending it right now. */
const WAITING_STATES = new Set(['queued', 'native'])

/** What the page shows as waiting. The queue widget lists unsent local items;
 *  a message the server holds during a turn is a "Queued" card in the
 *  transcript instead. Reading only the widget reported 0 while a card was up.
 *  An item shown in both places counts once. */
export function waitingCount(
  local: ReadonlyArray<{ id: string }>,
  held: ReadonlyArray<{ id: string; state?: string; committed?: boolean; rejected?: boolean; localResponse?: unknown }>,
): number {
  let ids: Set<string> | undefined
  for (const item of local) (ids ??= new Set()).add(item.id)
  for (const item of held) {
    if (item.committed || item.rejected || item.localResponse !== undefined) continue
    if (WAITING_STATES.has(item.state ?? '')) (ids ??= new Set()).add(item.id)
  }
  return ids?.size ?? 0
}

/** The fields that must hold still for the view to count as settled. Excludes
 *  `replayPct` (it ticks by design) — its `null`ness is already in `settling`. */
export function quiescenceKey(s: BridgeState): string {
  return [s.activeTabId, s.boundTabId, s.connectionStatus, s.entryCount, s.segmentCount, s.activeSegment, s.archived, s.working, s.compacting, s.settling, s.queued, s.busy].join('|')
}

export interface EntryPreview {
  type: string
  /** Tool name for a tool_use block, else ''. Without this a tool-only turn
   *  previews as empty text and reads as "nothing happened". */
  tool: string
  text: string
}

/** Flatten one entry to something assertable. Tool calls are named rather than
 *  rendered as blank, and non-rendering bookkeeping rows keep their type so a
 *  reader can see they are bookkeeping, not content. */
export function previewEntry(e: unknown): EntryPreview {
  const r = e as { type?: string; subtype?: string; message?: { content?: unknown }; content?: unknown }
  const c = r.message?.content ?? r.content
  const parts: string[] = []
  let tool = ''
  if (typeof c === 'string') parts.push(c)
  else if (Array.isArray(c)) {
    for (const b of c) {
      if (typeof b === 'string') { parts.push(b); continue }
      const blk = b as { type?: string; text?: string; name?: string; content?: unknown }
      if (blk.type === 'tool_use') { tool ||= String(blk.name ?? '?'); parts.push(`[tool:${String(blk.name ?? '?')}]`) }
      else if (blk.type === 'tool_result') parts.push('[tool_result]')
      else if (typeof blk.text === 'string') parts.push(blk.text)
    }
  }
  const type = r.subtype ? `${String(r.type ?? '?')}:${r.subtype}` : String(r.type ?? '?')
  return { type, tool, text: parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, 200) }
}
