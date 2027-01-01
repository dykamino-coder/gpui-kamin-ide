import { selectChatTab, tabs, ghostPinnedTabs, pinnedTabs } from '../../signals/tabs'
import { activeCustomizePanel, sidebarMode } from '../../signals/ui'
import { showToast } from '../../signals/toasts'
import type { PersistedTabState } from '@kamin/bridge-contracts/types'
import { scheduleSaveTabsState, togglePinTab } from '../../lib/tabs-persist'
import { errorText, ownErrors } from '../../lib/own-errors'
import { resumeChat } from '../../lib/chat-focus'
import { keepTyped } from './typed-while-opening'

export function activateSession(id: string): void {
  sidebarMode.value = 'sessions'; activeCustomizePanel.value = null
  selectChatTab(window.kaminBridge, id)
}
/** `open` answers with the chat it has opened; it gets what was typed since the press. */
async function opening(failure: string, open: () => Promise<string | null | undefined>): Promise<void> {
  const typed = keepTyped()
  let id: string | null | undefined
  try {
    id = await open()
    if (id) activateSession(id)
  } catch (error) { showToast({ type: 'error', title: failure, message: errorText(error) }) }
  finally { typed(id ?? undefined) }
}
export async function newSession(folder: boolean): Promise<void> {
  await opening('Session could not be opened', async () => {
    const bridge = ownErrors(window.kaminBridge)
    const cwd = folder ? await bridge.selectFolder() : ''
    if (folder && !cwd) return
    const config = await bridge.getConfig()
    return bridge.createTab({ ...config, cwd: cwd || '' })
  })
}
export async function resumeSession(conversationId: string, cwd: string): Promise<void> {
  await opening('Session could not be resumed', async () => {
    const open = tabs.value.find(t => t.conversationId === conversationId)
    if (open) return open.id
    const config = await ownErrors(window.kaminBridge).getConfig()
    return ownErrors(window.kaminBridge).resumeSession({ ...config, cwd, conversationId })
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
  await opening('Session could not be opened', async () => {
    const config = await ownErrors(window.kaminBridge).getConfig()
    const id = await ownErrors(window.kaminBridge).createTab({ ...config, cwd: saved.cwd })
    if (!id) return
    ghostPinnedTabs.value = ghostPinnedTabs.value.filter(g => g.id !== saved.id)
    if (!pinnedTabs.value.has(id)) togglePinTab(id)
    scheduleSaveTabsState()
    return id
  })
}
