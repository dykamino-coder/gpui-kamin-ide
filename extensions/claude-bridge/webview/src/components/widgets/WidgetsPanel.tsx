import { useSignalEffect } from '@preact/signals'
import { activeWidgets, watchReceipts } from '../../signals/widgets'
import { activeTabId } from '../../signals/tabs'
import { activeLocalQueue } from '../../signals/queue'
import { ElicitationWidget } from './ElicitationWidget'
import { connectorTitle } from './ConnectorForm'
import { McpElicitationWidget, type McpElicitationData } from './McpElicitationWidget'
import { PermissionWidget } from './PermissionWidget'
import { AskUserWidget } from './AskUserWidget'
import { QueueWidget } from './QueueWidget'
import { WidgetHeader } from './WidgetHeader'
import { WidgetBody } from './WidgetBody'
import cardStyles from './ElicitationWidget.module.css'
import type { ElicitationRequest, PermissionRequest } from '@kamin/bridge-contracts/types'
import styles from './WidgetsPanel.module.css'

export function WidgetsPanel() {
  const currentTabId = activeTabId.value
  // Show only widgets belonging to the active tab. Every widget now carries its
  // source tabId (permission too), so a request arriving for a non-active chat
  // stays scoped to that chat and re-appears when the user switches tabs.
  const widgets = activeWidgets.value.filter(w => {
    const widgetTabId = w.data?.tabId
    return !widgetTabId || widgetTabId === currentTabId
  })

  useSignalEffect(watchReceipts)

  const hasQueue = activeLocalQueue.value.length > 0
  const hasWidgets = widgets.length > 0 || hasQueue
  const panelClass = [styles.panel, hasWidgets ? styles.hasWidgets : ''].filter(Boolean).join(' ')

  return (
    <div class={panelClass}>
      {widgets.map(w => {
        const key = JSON.stringify([w.data?.tabId, w.type, w.requestId])
        if (w.closed) {
          const { toolName, message, connector } = w.data.request as ElicitationRequest
          return <div key={key} class={cardStyles.card} role="status">
            <WidgetHeader icon="fas fa-ban" title={connector ? connectorTitle(connector.name) : toolName || 'Question'} />
            <WidgetBody><div class="widget-message">{connector?.message ?? message}</div><p>Cancelled: connection lost</p></WidgetBody>
          </div>
        }
        if (w.type === 'elicitation') {
          return (
            <ElicitationWidget
              card={w.data}
              key={key}
              tabId={w.data.tabId}
              request={w.data.request as ElicitationRequest}
              answered={w.resolved}
            />
          )
        }
        if (w.type === 'permission') {
          return (
            <PermissionWidget
              key={key}
              tabId={w.data.tabId}
              request={w.data.request as PermissionRequest}
              answered={w.resolved}
            />
          )
        }
        if (w.type === 'askUser') {
          return (
            <AskUserWidget
              card={w.data}
              key={key}
              tabId={w.data.tabId}
              data={w.data.data}
              answered={w.resolved}
            />
          )
        }
        if (w.type === 'mcpElicitation') {
          return <McpElicitationWidget key={key} data={w.data as McpElicitationData} />
        }
        return null
      })}
      <QueueWidget />
    </div>
  )
}
