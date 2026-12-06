import { storage } from '@bridge/storage'
import { signal } from '@preact/signals'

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
