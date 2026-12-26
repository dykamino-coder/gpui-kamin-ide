// How often a session used each tool (the Tools panel), and the filter that shows
// the uses in the chat. It keeps NO records, only name → counter without repeats
// by uuid, so a replay or a reconnect does not count twice.
import { signal } from '@preact/signals'
import { stripMcpPrefix } from '../lib/mcp-tool-name'

export interface ToolUsage {
  name: string
  count: number
  /** Calls whose result came back as an error (`tool_result.is_error`). */
  failed: number
  lastTs: string
}

const countsByTab = new Map<string, Map<string, ToolUsage>>()
// Ids already counted: a window of the most recent ones (Set order is insertion
// order). Repeats come from a reconnect re-sending the recent tail; a replay
// from the start resets the tab first, so older ids never come back.
export const TOOL_USAGE_SEEN_MAX = 20_000
// Per counted id: the tool it called and whether its failure was counted. A
// result can come in another batch than its call, even before it on a replay.
interface Seen { name?: string; failed?: boolean; failedFirst?: boolean }
interface SeenWindow {
  ids: Map<string, Seen>
  oldest: IterableIterator<string>
}
const seenByTab = new Map<string, SeenWindow>()

/** Ids remembered for a tab (diagnostics and tests). */
export function toolUsageSeenCount(tabId: string): number {
  return seenByTab.get(tabId)?.ids.size ?? 0
}

/** A new version: the panel renders by it and not by the nested structures. */
export const toolUsageVersion = signal(0)

export function toolUsageForTab(tabId: string | null): ToolUsage[] {
  if (!tabId) return []
  const m = countsByTab.get(tabId)
  if (!m) return []
  // Newest first: sorted by the time of the last call, then by the counter
  // and the name.
  return [...m.values()].sort((a, b) =>
    b.lastTs.localeCompare(a.lastTs) || b.count - a.count || a.name.localeCompare(b.name))
}

export function recordToolUsage(tabId: string, entries: unknown[]): void {
  let changed = false
  let counts = countsByTab.get(tabId)
  let seen = seenByTab.get(tabId)
  const remember = (key: string): Seen => {
    if (!seen) {
      const ids = new Map<string, Seen>()
      seen = { ids, oldest: ids.keys() }
      seenByTab.set(tabId, seen)
    }
    let s = seen.ids.get(key)
    if (!s) {
      s = {}
      seen.ids.set(key, s)
      if (seen.ids.size > TOOL_USAGE_SEEN_MAX) {
        // Advance through insertion order once, including IDs added after the cursor was created.
        const first = seen.oldest.next()
        if (!first.done) seen.ids.delete(first.value)
      }
    }
    return s
  }
  const fail = (name: string): void => {
    const cur = counts?.get(name)
    if (cur) { cur.failed += 1; changed = true }
  }
  for (const raw of entries) {
    const e = raw as { type?: string; uuid?: string; timestamp?: string; message?: { content?: unknown } }
    const content = e.message?.content
    if (!Array.isArray(content)) continue
    if (e.type === 'user') {
      for (const b of content as Array<{ type?: string; tool_use_id?: string; is_error?: unknown }>) {
        if (b?.type !== 'tool_result' || b.is_error !== true || !b.tool_use_id) continue
        const s = remember(b.tool_use_id)
        if (s.failed || s.failedFirst) continue
        if (s.name) { s.failed = true; fail(s.name) } else s.failedFirst = true
      }
      continue
    }
    if (e.type !== 'assistant') continue
    for (const b of content as Array<{ type?: string; id?: string; name?: unknown }>) {
      if (b?.type !== 'tool_use' || typeof b.name !== 'string') continue
      // Repeats are found by the id of the tool_use block (unique), else by the record's uuid.
      const key = b.id || e.uuid
      if (!key) continue
      const s = remember(key)
      if (s.name) continue
      counts ??= new Map<string, ToolUsage>(); if (!countsByTab.has(tabId)) countsByTab.set(tabId, counts)
      const name = stripMcpPrefix(b.name)
      s.name = name
      const cur = counts.get(name)
      // lastTs only grows. Batches do NOT come in order of time: the replay of
      // subagent files and ranges follows the live tail, and taking the latest
      // arrival would move the date back, so the panel would look frozen.
      const ts = e.timestamp ?? ''
      if (cur) { cur.count += 1; if (ts > cur.lastTs) cur.lastTs = ts }
      else counts.set(name, { name, count: 1, failed: 0, lastTs: ts })
      if (s.failedFirst) { s.failedFirst = false; s.failed = true; fail(name) }
      changed = true
    }
  }
  if (changed) toolUsageVersion.value += 1
}

/** Clears a tab completely: before a replay from the start and when the tab closes. */
export function resetToolUsage(tabId: string): void {
  const had = countsByTab.delete(tabId)
  seenByTab.delete(tabId)
  if (had) toolUsageVersion.value += 1
}
