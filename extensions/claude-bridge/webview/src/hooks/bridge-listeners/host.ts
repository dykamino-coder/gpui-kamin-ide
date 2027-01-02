import { tabs, activeTabId, selectChatTab } from '../../signals/tabs'
import { markOpen } from '../../signals/open-timeline'
import { mcpLoading } from '../../signals/connection'
import { mcpServers } from '../../signals/customize'
import { onPageShown } from '../../lib/page-shown'
import { applyEditorSelection, readEditorSelections, seedEditorSelection } from '../../signals/file-viewer'
import { hasToken, onePage } from '../../signals/ui'
import type { ListenerPage } from './page'

/** MCP servers, the editor's selection and the host's own requests. */
export function listenToHost({ bridge, role }: ListenerPage): () => void {
  let disposed = false
  // MCP servers
  const unsubMcpServersChanged = bridge.onMcpServersChanged((servers) => {
    mcpServers.value = servers
  })

  let mcpEventSeen = false

  const unsubMcpLoading = bridge.onMcpLoading(() => {
    mcpEventSeen = true
    mcpLoading.value = true
    markOpen(activeTabId.value, 'mcp-loading')
  })

  const unsubMcpReady = bridge.onMcpReady(() => {
    mcpEventSeen = true
    mcpLoading.value = false
    markOpen(activeTabId.value, 'mcp-ready')
  })

  // An earlier connection or a late status reply must never override a push.
  const initialStatus = (ready: boolean | null) => {
    if (!disposed && !mcpEventSeen) mcpLoading.value = ready === false
  }

  void bridge.getMcpStatus().then(initialStatus, () => initialStatus(null))

  // Another page has set the token up, or it is gone. It moves nobody: jumping
  // into Settings here kicked the user out of the chat view.
  const unsubConfigReady = bridge.onConfigReady((ready: boolean) => { hasToken.value = ready })
  const unsubOnePage = bridge.onOnePage?.((one) => { onePage.value = one }) ?? (() => {})

  // CWD changed -- main process handles new tab creation
  const unsubCwdChanged = bridge.onCwdChanged((_cwd: string) => {
    // noop
  })

  // Mini-window toast route: user clicked "Open" → main focused this window
  // and sent us the target tab. Activate it so the user lands on the right
  // widget/terminal without hunting for it.
  const unsubToastRoute = bridge.onToastRoute(({ tabId }) => {
    if (!tabId) return
    if (tabs.value.find(t => t.id === tabId)) {
      selectChatTab(bridge, tabId)
    }
  })

  const unsubEditorSel = bridge.onEditorSelection(applyEditorSelection)
  const ask = (id: string) => bridge.getEditorSelection(id)
  const read = (id: string | null) => { void seedEditorSelection(id, ask) }
  const ahead = role === 'chat' ? tabs.subscribe(open => { readEditorSelections(open.map(tab => tab.id), ask) }) : undefined
  const selection = role === 'chat' ? activeTabId.subscribe(read) : undefined
  const shown = role === 'chat' && typeof document !== 'undefined' ? onPageShown(() => read(activeTabId.peek())) : undefined

  // The Tools panel (another iframe) handles toolusage-open itself and shows the
  // uses inside; the chat does not need to subscribe.

  return () => {
    disposed = true
    unsubMcpServersChanged()
    unsubMcpLoading()
    unsubMcpReady()
    unsubConfigReady()
    unsubOnePage()
    unsubCwdChanged()
    unsubToastRoute()
    unsubEditorSel()
    ahead?.()
    selection?.()
    shown?.()
  }
}
