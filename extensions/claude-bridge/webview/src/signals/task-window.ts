import { computed } from '@preact/signals'
import type { TaskReader } from '@kamin/bridge-client/chat-view'
import type { JsonlEntryData } from '../types/jsonl'
import { getJsonlEntries } from './jsonl-store'
import { getJsonlStructureVersion, unchangedPrefix } from './jsonl-structure'
import { activeTabId } from './tabs'
import { segmentIndexByTab } from './all-segments'

const NONE: readonly JsonlEntryData[] = []

/** A list of the active tab: the one of the whole transcript as the server's
 * index gives it, then the rows this page holds from where the index ends. */
export function taskWindow<T>(reader: TaskReader<T>) {
  let shown: { tab: string; history: unknown; version: number; value: T | null } | undefined
  return computed(() => {
    const tab = activeTabId.value
    const rows = tab ? getJsonlEntries(tab) : NONE
    const history = tab ? segmentIndexByTab.value.get(tab)?.lists : undefined
    if (!tab) {
      shown = undefined
      return reader.read({ rows: NONE })
    }
    const version = getJsonlStructureVersion(tab)
    const last = shown?.tab === tab ? shown : undefined
    // A streaming text frame and activity on other tabs leave the version alone.
    if (version && last && last.history === history && last.version === version) return last.value
    const unchanged = version && last ? unchangedPrefix(tab, last.version) : undefined
    const value = reader.read({ rows, history, unchanged })
    shown = { tab, history, version, value }
    return value
  })
}
