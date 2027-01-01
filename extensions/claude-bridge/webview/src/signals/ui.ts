import { storage } from "@bridge/storage"
import { computed, signal, type Signal } from '@preact/signals'
import type { OnePage } from '@kamin/bridge-contracts/tab-types'
import { DEFAULT_MODEL_ID } from '@kamin/bridge-client/composer'

export type SidebarMode = 'sessions' | 'customize'
export type CustomizePanel = 'landing' | 'settings' | 'skills' | 'agents' | 'mcp' | 'plugins' | 'sources' | 'monitors' | 'sync' | 'logs' | 'hooks' | 'stats' | 'design' | 'compatibility' | null

// True until the first `useInit` pass finishes restoring persisted tabs/state.
// Gates the main panel's empty view: while restoring we show a "Restoring…" cue
// instead of the "New session" welcome, so a returning user whose session is
// still loading doesn't think it's gone (and doesn't click New session by
// mistake). Flipped false in useInit's finally.
export const initializing = signal<boolean>(true)
// A start-up that FAILED, as opposed to one that found no sessions: the stage
// that failed, why, and the retry (which keeps what was already read). Shown by
// the roots in place of the empty surface while there is no bound tab.
export const initFailure = signal<{ stage: string; reason: string; retry: () => void } | null>(null)
export const sidebarMode = signal<SidebarMode>('sessions')
export const activeCustomizePanel = signal<CustomizePanel>(null)
export const currentEffort = signal('high')
/** The level last picked in each tab for an engine that does not report its own. */
export const pickedEffortByTab = signal(new Map<string, string>())
/** What a tab without a reported level shows: its own pick, never another tab's. */
export function pickedEffortFor(tabId: string | null): string | undefined {
  return tabId ? pickedEffortByTab.value.get(tabId) : currentEffort.value
}// Default model for fresh sessions (matches the server's DEFAULT_SESSION_MODEL).
// Opus 5.6 has a 1M context of its own (like Fable 5): no [1m] variants any more.
// Old sessions keep the model they have, even when the picker does not list it.
export { DEFAULT_MODEL_ID }
export const currentModel = signal(DEFAULT_MODEL_ID)
/** A turn-ending error's "Switch model" asks the model menu to open (TurnErrorNotice). */
export const modelMenuRequest = signal<{ at: number } | null>(null)

export interface FileAttachment {
  path: string
  name: string
  ext: string
  dataUri?: string // only for images
}
export const pendingAttachments = signal<FileAttachment[]>([])

export const tabActivity = signal<Map<string, { rawTitle: string; isWorking: boolean }>>(new Map())

export const pendingPlugins = signal(new Map<string, true>())
/** Chats back from a lost connection whose server has not said yet whether they work. */
export const unconfirmedWork = signal(new Map<string, true>())

function mark(store: Signal<Map<string, true>>, tabId: string, on: boolean): void {
  const current = store.peek()
  if (current.has(tabId) === on) return
  const next = new Map(current)
  if (on) next.set(tabId, true)
  else next.delete(tabId)
  store.value = next
}

export function notePendingPlugins(tabId: string, pending: boolean | undefined): void {
  if (pending !== undefined) mark(pendingPlugins, tabId, pending)
}

export const noteUnconfirmedWork = (tabId: string, on: boolean): void => mark(unconfirmedWork, tabId, on)

/** Tabs whose server stopped the idle CLI (`asleep`) or is starting it again
 *  (`waking`); absent = awake. Typing into an asleep chat warms it up. */
export const tabHibernation = signal<Map<string, 'asleep' | 'waking'>>(new Map())

export function setTabHibernation(tabId: string, state: 'asleep' | 'waking' | null): void {
  const current = tabHibernation.peek()
  if ((current.get(tabId) ?? null) === state) return
  const next = new Map(current)
  if (state) next.set(tabId, state)
  else next.delete(tabId)
  tabHibernation.value = next
}

/** A NARROW part of tabActivity: only whether a tab works. Readers that do not need
 *  the spinner's text (InputBar/QueueWidget/SessionItem/TabsBar) would render again
 *  on each new rawTitle, about once a second for a tab at work. It returns the SAME
 *  reference until some isWorking flips: signals compare with `===`, so the
 *  subscribers are not woken. */
let prevWorking: Map<string, boolean> = new Map()
export const tabWorking = computed<Map<string, boolean>>(() => {
  const src = tabActivity.value
  let changed = src.size !== prevWorking.size
  if (!changed) {
    for (const [id, a] of src) {
      if (prevWorking.get(id) !== a.isWorking) {
        changed = true
        break
      }
    }
  }
  if (!changed) return prevWorking
  const out = new Map<string, boolean>()
  for (const [id, a] of src) out.set(id, a.isWorking)
  prevWorking = out
  return out
})

// Per-tab "waiting for the user" — set by the deterministic Notification hook
// (permission prompt, idle nudge, a question the CLI is blocked on), cleared on
// the next UserPromptSubmit/Stop/SessionStart. Distinct from isWorking so the
// sidebar dot can tell "still thinking" from "needs YOU".
export const tabWaiting = signal<Map<string, boolean>>(new Map())

// Terminal (xterm console) visibility — persisted to storage.
// `viewerVisible` is the legacy name that actually gates the terminal.
// First-run default is OFF — most users don't need the raw xterm console.
const _initialViewerVisible = storage.getItem('jsonl-viewer-visible') === 'true'
export const viewerVisible = signal<boolean>(_initialViewerVisible)

// JSONL viewer panel visibility — independent toggle.
const _initialJsonlVisible = storage.getItem('jsonl-panel-visible') !== 'false'
export const jsonlVisible = signal<boolean>(_initialJsonlVisible)

// Server path + conversation IDs row visibility (persisted).
// First-run default is OFF — power-user diagnostic, not needed by default.
const _initialServerPathVisible = storage.getItem('server-path-visible') === 'true'
export const serverPathVisible = signal<boolean>(_initialServerPathVisible)

// Scroll-to-bottom tracking per visible panel. `true` = pinned at bottom.
// Seeded as true so the "Scroll down" pill stays hidden on fresh mount.
export const chatAtBottom = signal<boolean>(true)
export const terminalAtBottom = signal<boolean>(true)

// File-preview column — between chat and the right activity panel.
// Top region shows file content/details; bottom region shows a tooling
// pane (console / git history / etc). Both visibilities + width + split
// persist via main/config/store.ts (read on init in App, written
// debounced from the panel itself). Defaults are reasonable for first-
// run: closed by default, comfortable widths.
export const filePanelVisible = signal<boolean>(false)
export const filePanelBottomVisible = signal<boolean>(false)
export const filePanelSplit = signal<number>(0.6)

// User-pinned chat title colors. Key = sessionTitle (so the colour follows the
// agent name across resume/reopen), value = hex from the agent palette. Persisted.
const _pinnedTitleColorsRaw = storage.getItem('pinned-title-colors')
let _pinnedTitleColors: Record<string, string> = {}
try { _pinnedTitleColors = _pinnedTitleColorsRaw ? JSON.parse(_pinnedTitleColorsRaw) : {} } catch { /* ignore */ }
export const pinnedTitleColors = signal<Record<string, string>>(_pinnedTitleColors)

// Token gate: true only when bridge.getConfig returned a non-empty token.
// Seeded as undefined (= "still loading") so the gate modal doesn't flash on
// mount before useInit reads the config.
export const hasToken = signal<boolean | undefined>(undefined)
/** Set in the page of one chat (the Zen mode of the program). */
export const onePage = signal<OnePage | undefined>(undefined)
