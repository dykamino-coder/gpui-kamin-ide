import { selectChatTab, tabs, ghostPinnedTabs, pinnedTabs } from '../../signals/tabs'
import { activeCustomizePanel, sidebarMode } from '../../signals/ui'
import { showToast } from '../../signals/toasts'
import type { PersistedTabState } from '@kamin/bridge-contracts/types'
import { scheduleSaveTabsState, togglePinTab } from '../../lib/tabs-persist'
import { errorText, ownErrors } from '../../lib/own-errors'
import { resumeChat } from '../../lib/chat-focus'

export function activateSession(id: string): void {
  sidebarMode.value = 'sessions'; activeCustomizePanel.value = null
  selectChatTab(window.kaminBridge, id)
}
export async function newSession(folder: boolean): Promise<void> {
  try {
    const bridge = ownErrors(window.kaminBridge)
    const cwd = folder ? await bridge.selectFolder() : ''
    if (folder && !cwd) return
    const config = await bridge.getConfig()
    const id = await bridge.createTab({ ...config, cwd: cwd || '' })
    if (id) activateSession(id)
  } catch (error) { showToast({ type: 'error', title: 'Session could not be opened', message: errorText(error) }) }
}
export async function resumeSession(conversationId: string, cwd: string): Promise<void> {
  const open = tabs.value.find(t => t.conversationId === conversationId)
  if (open) { activateSession(open.id); return }
  try {
    const config = await ownErrors(window.kaminBridge).getConfig()
    const id = await ownErrors(window.kaminBridge).resumeSession({ ...config, cwd, conversationId })
    if (id) activateSession(id)
  } catch (error) { showToast({ type: 'error', title: 'Session could not be resumed', message: errorText(error) }) }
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
  try {
    const config = await ownErrors(window.kaminBridge).getConfig()
    const id = await ownErrors(window.kaminBridge).createTab({ ...config, cwd: saved.cwd })
    if (!id) return
    ghostPinnedTabs.value = ghostPinnedTabs.value.filter(g => g.id !== saved.id)
    if (!pinnedTabs.value.has(id)) togglePinTab(id)
    scheduleSaveTabsState()
    activateSession(id)
  } catch (error) { showToast({ type: 'error', title: 'Session could not be opened', message: errorText(error) }) }
}
