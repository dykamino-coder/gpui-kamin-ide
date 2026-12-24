import { computed } from '@preact/signals'
import { stripMcpPrefix } from '../lib/mcp-tool-name'
import type { ContentBlock, JsonlEntryData } from '../types/jsonl'
import { jsonlEntriesByTab } from './jsonl-store'
import { getJsonlStructureVersion, unchangedPrefix } from './jsonl-structure'
import { activeTabId } from './tabs'
import { segmentIndexByTab } from './all-segments'
import type { TaskHistory } from '@kamin/bridge-contracts/task-history-index'

type Call = { block: ContentBlock; timestamp?: string }
type WindowState = {
  tab: string
  past: TaskHistory | undefined
  version: number
  length: number
  calls: Call[]
  ids: Map<string, string>
  results: Map<string, number>
}

const NONE: readonly JsonlEntryData[] = []

/** The lists of the whole transcript as the server's index gives them, then the
 * rows this page holds from where the index ends.
 * Keep only task calls and result positions for the active tab. File reads
 * and images must neither evict task confirmations nor stay alive here.
 * A result can arrive before its call during replay. */
export function taskWindow<T>(kind: 'plan' | 'todos', build: (source: {
  calls: readonly Call[]
  result: (id?: string) => ContentBlock | undefined
  previous: T | null
  from: number
}) => T | null) {
  let state: WindowState | undefined
  let value: T | null = null
  return computed(() => {
    const tab = activeTabId.value
    const entries = (tab ? jsonlEntriesByTab.value.get(tab) : undefined) ?? NONE
    const past = tab ? segmentIndexByTab.value.get(tab)?.lists : undefined
    const older = (past?.rows ?? NONE) as readonly JsonlEntryData[]
    const length = older.length + entries.length
    const rowAt = (i: number) => (i < older.length ? older[i] : entries[i - older.length])
    if (!tab || !length) {
      state = undefined
      value = null
      return null
    }
    const version = getJsonlStructureVersion(tab)
    // A streaming text frame and activity on other tabs leave the version alone.
    if (version && state?.tab === tab && state.past === past && state.version === version) return value
    const reset = !version || state?.tab !== tab || state.past !== past || length < state.length ||
      unchangedPrefix(tab, state.version) < state.length - older.length
    if (!state || reset) state = { tab, past, version, length: 0, calls: [], ids: new Map(), results: new Map() }
    const { calls, ids, results } = state
    let changed = reset
    // Only appended edits can start from the prior plan. Confirmations,
    // refusals and new creations can change ids or undo earlier calls.
    let from = calls.length
    for (let i = state.length; i < length; i++) {
      const row = rowAt(i)!
      if (past && i >= older.length && (row as { _pos?: number })._pos! < past.end) continue
      const blocks = row.message?.content
      if (!Array.isArray(blocks)) continue
      for (const block of blocks) {
        if (row.type === 'assistant' && block?.type === 'tool_use') {
          const name = stripMcpPrefix(String(block.name ?? ''))
          if (kind === 'plan' ? name !== 'TaskCreate' && name !== 'TaskUpdate' : name !== 'TodoWrite') continue
          if (name === 'TaskCreate') from = 0
          calls.push({ block, timestamp: row.timestamp })
          if (block.id) ids.set(block.id, name)
          changed = true
        } else if (row.type === 'user' && block?.type === 'tool_result' && block.tool_use_id) {
          const id = block.tool_use_id
          if (kind === 'todos') {
            // Tail-first replay can deliver a refusal before its call. Keep
            // only unresolved failures and invalidate only a known list.
            if (block.is_error === true) results.set(id, i)
            else if (!results.delete(id)) continue
            if (ids.has(id)) changed = true
            continue
          }
          // A first success simply confirms an optimistic edit. A later
          // correction may replace a failure and must replay the plan.
          const confirmedEdit = !block.is_error && ids.get(id) === 'TaskUpdate' && !results.has(id)
          results.set(id, i)
          if (!confirmedEdit && ids.has(id)) {
            changed = true
            from = 0
          }
        }
      }
    }
    state.version = version
    state.length = length
    if (!changed) return value
    const result = (id?: string) => {
      const index = id ? results.get(id) : undefined
      if (index === undefined) return
      const blocks = rowAt(index)?.message?.content
      if (!Array.isArray(blocks)) return
      for (let i = blocks.length - 1; i >= 0; i--) {
        const b = blocks[i]
        if (b?.type === 'tool_result' && b.tool_use_id === id) return b
      }
    }
    value = build({ calls, result, previous: from ? value : null, from })
    return value
  })
}
