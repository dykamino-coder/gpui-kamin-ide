import { signal, computed } from '@preact/signals'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import type { FilePanelSelection as SelectionInfo } from '@kamin/bridge-contracts/file-panel-state'
import { activeTabId } from './tabs'

type HostSelection = { tabId: string; selection: SelectionInfo | null }
export const hostEditorSelection = signal<HostSelection | null>(null)
let editorSelectionSeq = 0

export function applyEditorSelection(tabId: string, selection: SelectionInfo | null): void {
  if (!tabId || tabId !== activeTabId.peek()) return
  editorSelectionSeq++
  hostEditorSelection.value = { tabId, selection }
}

// Ответ старого хоста без id и запоздавший ответ после смены чата не подходят.
export async function seedEditorSelection(tabId: string | null, read: (id: string) => Promise<HostSelection | null>): Promise<void> {
  const asked = ++editorSelectionSeq
  if (hostEditorSelection.peek()?.tabId !== tabId) hostEditorSelection.value = null
  if (!tabId) return
  try {
    const result = await read(tabId)
    if (editorSelectionSeq === asked && activeTabId.peek() === tabId)
      hostEditorSelection.value = result?.tabId === tabId ? result : null
  } catch { /* следующее событие редактора обновит снимок */ }
}

// Полоса и отправка читают один снимок.
export function selectionFor(tabId: string): SelectionInfo | null {
  const host = hostEditorSelection.value
  return host?.tabId === tabId ? host.selection : null
}

export const activeSelection = computed(() => activeTabId.value ? selectionFor(activeTabId.value) : null)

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
