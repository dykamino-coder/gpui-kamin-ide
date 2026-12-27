import { signal } from '@preact/signals'
import type { JsonlEntry } from '@kamin/bridge-client/transcript'
import { ToolUsageIndex, type ToolUsage } from '@kamin/bridge-contracts/tool-usage-index'

export { TOOL_USAGE_SEEN_MAX } from '@kamin/bridge-contracts/tool-usage-index'

// A complete snapshot replaces the window, never adds to it. Live growth is
// announced by the same forward reader that indexed the file. Only a page
// still waiting for an index, holding the empty snapshot of a new chat or
// attached to an older server folds rows.
interface UsageState {
  complete?: ToolUsage[]
  window?: ToolUsageIndex
  legacy?: boolean
}
const byTab = new Map<string, UsageState>()
export const toolUsageVersion = signal(0)

export function toolUsageSeenCount(tabId: string): number {
  return byTab.get(tabId)?.window?.retained ?? 0
}

export function toolUsageScope(tabId: string): 'complete' | 'loading' | 'window' {
  const state = byTab.get(tabId)
  return state?.complete ? 'complete' : state?.legacy ? 'window' : 'loading'
}

export function toolUsageForTab(tabId: string | null): ToolUsage[] {
  const state = tabId ? byTab.get(tabId) : undefined
  const usage = state?.complete?.length ? state.complete.slice() : state?.window?.snapshot() ?? []
  return usage.sort((a, b) =>
    b.lastTs.localeCompare(a.lastTs) || b.count - a.count || a.name.localeCompare(b.name))
}

export function acceptToolUsage(tabId: string, usage: ToolUsage[] | undefined): void {
  if (usage) byTab.set(tabId, { complete: usage })
  else byTab.set(tabId, { window: byTab.get(tabId)?.window, legacy: true })
  toolUsageVersion.value++
}

export function recordToolUsage(tabId: string, entries: unknown[]): void {
  const state = byTab.get(tabId) ?? {}
  if (state.complete?.length) return
  const window = state.window ??= new ToolUsageIndex()
  byTab.set(tabId, state)
  let changed = false
  for (const entry of entries) if (window.add(entry as JsonlEntry)) changed = true
  if (changed) toolUsageVersion.value++
}

export function resetToolUsage(tabId: string): void {
  if (byTab.delete(tabId)) toolUsageVersion.value++
}
