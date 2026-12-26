import { projectTaskRows } from '@kamin/bridge-client/chat-view'
import type { JsonlEntryData } from '../types/jsonl'

// A later batch may correct a failed call. Keep only outstanding failure
// IDs across batches, with the same lifetime as the projected transcript.
const failuresByTab = new Map<string, Set<string>>()

export function clearTaskProjection(tabId: string): void {
  failuresByTab.delete(tabId)
}

export function projectTabTasks(tabId: string, entries: JsonlEntryData[]): JsonlEntryData[] {
  const failures = failuresByTab.get(tabId) ?? new Set<string>()
  const projected = projectTaskRows(entries, failures)
  if (failures.size) failuresByTab.set(tabId, failures)
  else clearTaskProjection(tabId)
  return projected
}
