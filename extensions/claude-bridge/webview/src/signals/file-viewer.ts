import { signal, computed } from '@preact/signals'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import type { FilePanelSelection as SelectionInfo } from '@kamin/bridge-contracts/file-panel-state'
import { activeTabId } from './tabs'

type HostSelection = { tabId: string; selection: SelectionInfo | null }
export const hostEditorSelection = signal<HostSelection | null>(null)
let editorSelectionSeq = 0
/** The open file of every chat here, as the host told it last: the line over the
 *  field stands from the first frame of a chat and its rows do not move for it. */
const known = new Map<string, SelectionInfo | null | undefined>()

export function applyEditorSelection(tabId: string, selection: SelectionInfo | null): void {
  if (tabId) known.set(tabId, selection)
  if (!tabId || tabId !== activeTabId.peek()) return
  editorSelectionSeq++
  hostEditorSelection.value = { tabId, selection }
}

// Ответ старого хоста без id и запоздавший ответ после смены чата не подходят.
export async function seedEditorSelection(tabId: string | null, read: (id: string) => Promise<HostSelection | null>): Promise<void> {
  const asked = ++editorSelectionSeq
  if (hostEditorSelection.peek()?.tabId !== tabId) {
    const selection = tabId && known.get(tabId)
    hostEditorSelection.value = tabId && selection ? { tabId, selection } : null
  }
  if (!tabId) return
  try {
    const result = await read(tabId)
    if (editorSelectionSeq === asked && result?.tabId === tabId) known.set(tabId, result.selection)
    if (editorSelectionSeq === asked && activeTabId.peek() === tabId)
      hostEditorSelection.value = result?.tabId === tabId ? result : null
  } catch { /* следующее событие редактора обновит снимок */ }
}

/** The chats that are open have their files before they are looked at. */
export function readEditorSelections(open: readonly string[], read: (id: string) => Promise<HostSelection | null>): void {
  for (const id of known.keys()) if (!open.includes(id)) known.delete(id)
  for (const id of open) {
    if (known.has(id)) continue
    known.set(id, undefined)
    void read(id).then(result => {
      // What was told meanwhile is newer.
      if (result?.tabId === id && known.has(id) && known.get(id) === undefined) known.set(id, result.selection)
    }, () => { /* read again when the chat is opened */ })
  }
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
