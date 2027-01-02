import { activeTabId, beginTabOpen, selectChatTab, tabs, ghostPinnedTabs, pinnedTabs } from '../../signals/tabs'
import { activeCustomizePanel, sidebarMode } from '../../signals/ui'
import { showToast } from '../../signals/toasts'
import type { PersistedTabState } from '@kamin/bridge-contracts/types'
import { scheduleSaveTabsState, togglePinTab } from '../../lib/tabs-persist'
import { errorText, ownErrors } from '../../lib/own-errors'
import { resumeChat } from '../../lib/chat-focus'
import { keepTyped, leaveOpening } from './typed-while-opening'

let choice: { id?: string } = {}

export function activateSession(id: string): void {
  leaveOpening()
  choice = { id }
  show(id)
}
function show(id: string): void {
  sidebarMode.value = 'sessions'; activeCustomizePanel.value = null
  selectChatTab(window.kaminBridge, id)
}
/** `open` answers with the chat it has opened; it gets what was typed since the press. */
async function opening(target: string, failure: string,
  open: (tabId: string, claim: (target: string) => void) => Promise<string | null | undefined>): Promise<void> {
  const request = beginTabOpen()
  const typed = keepTyped(target, request.tabId)
  const pick: typeof choice = {}
  choice = pick
  let id: string | null | undefined
  let alreadyActive = false
  try {
    id = await open(request.tabId, typed.claim)
    alreadyActive = activeTabId.peek() === id
    if (id && choice === pick) {
      pick.id = id
      show(id)
    } else if (id && choice.id && choice.id !== id && activeTabId.peek() === choice.id) {
      // Позднее создание поменяло активный чат хоста. Возвращаем последний выбор.
      selectChatTab(window.kaminBridge, choice.id)
    }
  } catch (error) { showToast({ type: 'error', title: failure, message: errorText(error) }) }
  finally { request.done(); typed.finish(id ?? undefined, alreadyActive) }
}
export async function newSession(folder: boolean): Promise<void> {
  await opening(folder ? 'folder' : 'new', 'Session could not be opened', async (tabId, claim) => {
    const bridge = ownErrors(window.kaminBridge)
    const cwd = folder ? await bridge.selectFolder() : ''
    if (folder && !cwd) return
    if (cwd) claim('folder:' + cwd)
    const config = await bridge.getConfig()
    return bridge.createTab({ ...config, tabId, cwd: cwd || '' })
  })
}
export async function resumeSession(conversationId: string, cwd: string): Promise<void> {
  await opening('resume:' + conversationId, 'Session could not be resumed', async tabId => {
    const open = tabs.value.find(t => t.conversationId === conversationId)
    if (open) return open.id
    const config = await ownErrors(window.kaminBridge).getConfig()
    return ownErrors(window.kaminBridge).resumeSession({ ...config, tabId, cwd, conversationId })
  })
}
export function renameSession(id: string): void {
  activateSession(id)
  // Same CLI rename flow as the native host; title events update every view.
  window.kaminBridge.submitText(id, '/rename')
  // Double click leaves the tab/row itself focused. A keyboard menu owns its return.
  if (document.activeElement?.matches('.ws-session-open,[role=tab]')) resumeChat()
}
export function closeSession(id: string): void {
  window.kaminBridge.closeTab(id)
}

/** Empty pinned sessions have no conversation to resume; preserve their folder and pin. */
export async function wakeSession(saved: PersistedTabState): Promise<void> {
  if (saved.conversationId) { await resumeSession(saved.conversationId, saved.cwd); return }
  await opening('pin:' + saved.id, 'Session could not be opened', async tabId => {
    const config = await ownErrors(window.kaminBridge).getConfig()
    const id = await ownErrors(window.kaminBridge).createTab({ ...config, tabId, cwd: saved.cwd })
    if (!id) return
    ghostPinnedTabs.value = ghostPinnedTabs.value.filter(g => g.id !== saved.id)
    if (!pinnedTabs.value.has(id)) togglePinTab(id)
    scheduleSaveTabsState()
    return id
  })
}
