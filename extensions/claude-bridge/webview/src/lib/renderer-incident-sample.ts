import { SCROLL_UP_MAX, STORE_WINDOW } from '../signals/jsonl'
import { scrollCounters } from '../components/jsonl-viewer/scroll-motion'
import { readSharedHeapMB } from './host-ready'

import type { AgentRetentionCounters, IncidentSampleRole, RendererIncidentSample } from '@kamin/bridge-contracts/renderer-sample'
export type { AgentRetentionCounters, IncidentSampleRole, RendererIncidentSample }

interface RetentionSlot { tabId?: string; entries: readonly unknown[]; seen?: { size: number } }

/** Counters over the subagent transcript map; aliases of one slot count once. */
export function countAgentRetention(
  slots: ReadonlyMap<string, RetentionSlot>,
  openTabIds: ReadonlySet<string>,
): AgentRetentionCounters {
  const unique = new Set(slots.values())
  let storedEntries = 0, uuidIndex = 0, closedTabSlots = 0
  for (const slot of unique) {
    storedEntries += slot.entries.length
    uuidIndex += slot.seen?.size ?? 0
    if (slot.tabId !== undefined && !openTabIds.has(slot.tabId)) closedTabSlots += 1
  }
  return { slots: unique.size, storedEntries, uuidIndex, closedTabSlots }
}

export function buildRendererIncidentSample(
  role: IncidentSampleRole,
  store: ReadonlyMap<string, readonly unknown[]>,
  activeTabId: string | null,
  heapMB = readSharedHeapMB(),
  agentRetention?: AgentRetentionCounters,
): RendererIncidentSample {
  let retainedEntries = 0
  for (const entries of store.values()) retainedEntries += entries.length
  const activeEntries = activeTabId ? (store.get(activeTabId)?.length ?? 0) : 0
  return {
    role,
    ...(heapMB === undefined ? {} : { heapMB }),
    retainedTabs: store.size,
    retainedEntries,
    activeEntries,
    storeWindow: STORE_WINDOW,
    scrollUpMax: SCROLL_UP_MAX,
    windowState: activeEntries > SCROLL_UP_MAX ? 'over-configured-window' : 'within-configured-window',
    ...(agentRetention ? { agentRetention } : {}),
    ...(role === 'chat' ? { scroll: { ...scrollCounters } } : {}),
  }
}
