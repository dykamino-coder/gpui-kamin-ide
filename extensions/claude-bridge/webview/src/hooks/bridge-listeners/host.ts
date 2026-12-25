import { tabs, activeTabId, selectChatTab } from '../../signals/tabs'
import { markOpen } from '../../signals/open-timeline'
import { mcpLoading } from '../../signals/connection'
import { mcpServers } from '../../signals/customize'
import { applyEditorSelection } from '../../signals/file-viewer'
import type { ListenerPage } from './page'

/** MCP servers, the editor's selection and the host's own requests. */
export function listenToHost({ bridge }: ListenerPage): () => void {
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

  // Config ready — no-op. First-run UX is handled by NoTokenGateModal, not
  // by auto-navigation. Jumping into Settings on every config-ready signal
  // kicked the user out of the chat view.
  const unsubConfigReady = bridge.onConfigReady((_hasConfig: boolean) => { /* intentionally blank */ })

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

  // KaminIDE's host Monaco editor active file + selection → drives the
  // composer's "attach file" toggle (editor-context appended on send).
  const unsubEditorSel = bridge.onEditorSelection(applyEditorSelection)

  // Клик в панели Tools (другой iframe) → чат раскрывает применения тула.
  // toolusage-open теперь потребляет сама панель Tools (инлайн-просмотр);
  // чату подписка не нужна.

  return () => {
    disposed = true
    unsubMcpServersChanged()
    unsubMcpLoading()
    unsubMcpReady()
    unsubConfigReady()
    unsubCwdChanged()
    unsubToastRoute()
    unsubEditorSel()
  }
}
