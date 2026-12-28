import { storage } from '@bridge/storage'
import { batch, signal, computed, effect } from '@preact/signals'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import type { FilePanelSelection as SelectionInfo, FilePanelTab } from '@kamin/bridge-contracts/file-panel-state'
import { removeTabValue } from './tab-value'
import { activeTabId, tabs } from './tabs'

/** Per-(chat tab) list of open file paths + which one is active. */
export const openFilesByTab = signal<Map<string, FilePanelTab['files']>>(new Map())
export const activeFileByTab = signal<Map<string, string | null>>(new Map())

export const activeSelectionByTab = signal<Map<string, SelectionInfo | null>>(new Map())

export function setActiveSelection(tabId: string, info: SelectionInfo | null): void {
  const next = new Map(activeSelectionByTab.value)
  next.set(tabId, info)
  activeSelectionByTab.value = next
}

/** KaminIDE publishes Monaco's current selection through the extension host. */
export const hostEditorSelection = signal<SelectionInfo | null>(null)

// The host's selection events and the initial read share one sequence: a read
// answers only for the moment it was asked, so an event after it wins.
let editorSelectionSeq = 0

/** A selection event from the host editor. */
export function applyEditorSelection(selection: SelectionInfo | null): void {
  editorSelectionSeq++
  hostEditorSelection.value = selection
}

/** Read the host editor's current selection; kept only if no event came meanwhile. */
export async function seedEditorSelection(read: () => Promise<SelectionInfo | null>): Promise<void> {
  const asked = ++editorSelectionSeq
  try {
    const selection = await read()
    if (editorSelectionSeq === asked) hostEditorSelection.value = selection
  } catch { /* no editor answer: the next event sets it */ }
}

export const activeSelection = computed<SelectionInfo | null>(() => {
  if (hostEditorSelection.value) return hostEditorSelection.value
  // Browser workspaces retain a per-chat selection across page reloads.
  const id = activeTabId.value
  return (id ? activeSelectionByTab.value.get(id) : null) ?? null
})

/** User toggle — when ON, every chat message
 *  automatically appends the active file's path + selected lines (or
 *  caret position) to the message body. Off by default. The host keeps it
 *  with the layout: the state of this page belongs to one project. */
export const attachActiveFile = signal<boolean>(false)
let attachChosen = false
export function setAttachActiveFile(on: boolean, bridge: Pick<KaminBridgeApi, 'setLayout'>): void {
  attachChosen = true
  attachActiveFile.value = on
  bridge.setLayout({ attachActiveFile: on })
}

/** The host's value at start, unless the reader has chosen before it came. */
export function hydrateAttachActiveFile(on: unknown): void {
  if (typeof on === 'boolean' && !attachChosen) attachActiveFile.value = on
}

type FileViewMode = 'code' | 'preview'

const PREVIEW_MODE_STORAGE_KEY = 'preview-mode-by-path-v1'
function loadPreviewModes(): Record<string, FileViewMode> {
  try {
    const raw = storage.getItem(PREVIEW_MODE_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return typeof parsed === 'object' && parsed ? parsed : {}
  } catch { return {} }
}
function savePreviewModes(map: Map<string, FileViewMode>): void {
  try {
    const obj: Record<string, FileViewMode> = {}
    for (const [k, v] of map) obj[k] = v
    storage.setItem(PREVIEW_MODE_STORAGE_KEY, JSON.stringify(obj))
  } catch { /* quota / privacy mode */ }
}

export const previewModeByPath = signal<Map<string, FileViewMode>>(
  new Map(Object.entries(loadPreviewModes())),
)

export function setPreviewMode(_tabId: string, filePath: string, mode: FileViewMode): void {
  const next = new Map(previewModeByPath.value)
  next.set(filePath, mode)
  previewModeByPath.value = next
  savePreviewModes(next)
}

export function getOpenFiles(tabId: string): FilePanelTab['files'] {
  return openFilesByTab.value.get(tabId) ?? []
}
function getActiveFile(tabId: string): string | null {
  return activeFileByTab.value.get(tabId) ?? null
}

function setOpenFiles(tabId: string, files: FilePanelTab['files']): void {
  const next = new Map(openFilesByTab.peek())
  next.set(tabId, files)
  openFilesByTab.value = next
}
function setActiveFile(tabId: string, filePath: string | null): void {
  const next = new Map(activeFileByTab.peek())
  next.set(tabId, filePath)
  activeFileByTab.value = next
}

export function openFileInTab(tabId: string, filePath: string): void {
  const existing = getOpenFiles(tabId)
  batch(() => {
    if (!existing.includes(filePath)) setOpenFiles(tabId, [...existing, filePath])
    if (getActiveFile(tabId) !== filePath) {
      setActiveSelection(tabId, null)
      setActiveFile(tabId, filePath)
    }
  })
}

export function closeFileInTab(tabId: string, filePath: string): void {
  batch(() => closeFile(tabId, filePath))
}

function closeFile(tabId: string, filePath: string): void {
  const existing = getOpenFiles(tabId)
  const idx = existing.indexOf(filePath)
  if (idx < 0) return
  const next = existing.slice()
  next.splice(idx, 1)
  setOpenFiles(tabId, next)
  if (activeSelectionByTab.peek().get(tabId)?.path === filePath) setActiveSelection(tabId, null)
  // If we closed the active file, fall back to the neighbour (right,
  // then left) — matches VSCode/JetBrains tab-close behaviour.
  if (getActiveFile(tabId) === filePath) {
    const fallback = next[idx] ?? next[idx - 1] ?? null
    setActiveFile(tabId, fallback)
  }
}

const PERSIST_KEY = 'file-viewer-state-v1'
type PersistedFileViewerState = Record<string, { openFiles: string[]; activeFile: string | null }>

function loadPersisted(): PersistedFileViewerState {
  try {
    const raw = storage.getItem(PERSIST_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return typeof parsed === 'object' && parsed ? parsed : {}
  } catch { return {} }
}

function savePersisted(state: PersistedFileViewerState): void {
  try { storage.setItem(PERSIST_KEY, JSON.stringify(state)) } catch { /* quota / privacy mode */ }
}

let persistTimer: ReturnType<typeof setTimeout> | null = null
function scheduleSnapshot(): void {
  if (persistTimer) clearTimeout(persistTimer)
  persistTimer = setTimeout(() => {
    persistTimer = null
    const filesByTab = openFilesByTab.peek()
    if (!filesByTab.size) return
    let state: PersistedFileViewerState | undefined
    for (const { id: tabId, conversationId: convId } of tabs.peek()) {
      const files = filesByTab.get(tabId)
      if (!files) continue
      if (!convId) continue
      state ??= loadPersisted()
      state[convId] = {
        openFiles: files,
        activeFile: activeFileByTab.value.get(tabId) ?? null,
      }
    }
    if (state) savePersisted(state)
  }, 350)
}

// Snapshot whenever the open-files set or active-file pointer changes.
// `effect` from @preact/signals re-runs on every dependent signal flip;
// schedule a debounced write to keep storage IO bounded under heavy
// editor activity.
effect(() => {
  // Touch both signals so the effect tracks them.
  void openFilesByTab.value
  void activeFileByTab.value
  scheduleSnapshot()
})

// Hydrate any tab that lands in `tabs.value` with a recoverable
// conversationId — but only once per live tabId so a user-driven close
// doesn't get clobbered by a re-hydration.
const hydratedTabs = new Set<string>()
effect(() => {
  let persisted: PersistedFileViewerState | undefined
  for (const tab of tabs.value) {
    if (hydratedTabs.has(tab.id)) continue
    const convId = tab.conversationId
    if (!convId) continue
    hydratedTabs.add(tab.id)
    if (openFilesByTab.peek().has(tab.id)) continue
    persisted ??= loadPersisted()
    const saved = persisted[convId]
    if (!Array.isArray(saved?.openFiles) || !saved.openFiles.length ||
      !saved.openFiles.every(path => typeof path === 'string' && path)) continue
    setOpenFiles(tab.id, saved.openFiles)
    if (saved.activeFile && saved.openFiles.includes(saved.activeFile)) {
      setActiveFile(tab.id, saved.activeFile)
    } else {
      setActiveFile(tab.id, saved.openFiles[0] ?? null)
    }
  }
})

export function forgetFileContext(id: string): void {
  hydratedTabs.delete(id)
  removeTabValue(openFilesByTab, id)
  removeTabValue(activeFileByTab, id)
  removeTabValue(activeSelectionByTab, id)
}
