import { storage } from '@bridge/storage'
import { computed, signal } from '@preact/signals'
import { activeTabId } from './tabs'
import { jsonlEntriesByTab, getJsonlStructureVersion } from './jsonl'
import { compactSegments, activeSegmentIdx } from './compact-segments'
import { getRenderModel } from '../components/jsonl-viewer/derived-cache'

export const HIDE_SYSTEM_LINES_KEY = 'hide-system-lines'

export interface HideSystemLinesLayoutBridge {
  setLayout?: (patch: { hideSystemLines?: boolean }) => void
}

/** Read the persisted preference from webview state; defaults to hidden (true). */
export function readStoredHideSystemLines(): boolean {
  try {
    return storage.getItem(HIDE_SYSTEM_LINES_KEY) !== 'false'
  } catch {
    return true
  }
}

/** Client-wide display preference: hide system/status lines in chat. Default: ON. */
export const hideSystemLines = signal<boolean>(readStoredHideSystemLines())

// Guard against a late async `bridge.getLayout()` reply overwriting an explicit toggle.
let userToggled = false

/** Toggle and persist the client-wide preference in both webview storage and host ConfigStore. */
export function setHideSystemLines(hide: boolean, bridge?: HideSystemLinesLayoutBridge): void {
  userToggled = true
  hideSystemLines.value = hide
  try {
    storage.setItem(HIDE_SYSTEM_LINES_KEY, String(hide))
  } catch {
    /* noop */
  }
  try {
    bridge?.setLayout?.({ hideSystemLines: hide })
  } catch {
    /* noop */
  }
}

/** Hydrate the persisted host ConfigStore value during startup unless the user already toggled. */
export function hydrateHideSystemLines(hide: boolean): void {
  if (userToggled) return
  hideSystemLines.value = hide
  try {
    storage.setItem(HIDE_SYSTEM_LINES_KEY, String(hide))
  } catch {
    /* noop */
  }
}

/** Reset module state for isolated unit tests. */
export function resetHideSystemLinesState(): void {
  userToggled = false
  hideSystemLines.value = readStoredHideSystemLines()
}

/** Number of hideable system lines in the active tab's current segment.
 *  Reads the structure-version-cached render model, so streaming text deltas
 *  return the same primitive number and do not re-render subscribers. */
export const activeSystemLineCount = computed<number>(() => {
  const tabId = activeTabId.value
  if (!tabId) return 0
  const entries = jsonlEntriesByTab.value.get(tabId)
  if (!entries || entries.length === 0) return 0
  const segs = compactSegments.value
  const segIdx = activeSegmentIdx.value
  const version = getJsonlStructureVersion(tabId)
  return getRenderModel(tabId, entries, segs, segIdx, version).systemLineCount
})
