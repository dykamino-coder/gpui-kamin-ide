import { useSignalEffect } from '@preact/signals'
import { activeWidgets, cardTab, watchReceipts } from '../../signals/widgets'
import { activeTabId } from '../../signals/tabs'
import { activeLocalQueue } from '../../signals/queue'
import { ElicitationWidget } from './ElicitationWidget'
import { connectorTitle } from './ConnectorForm'
import { McpElicitationWidget } from './McpElicitationWidget'
import { PermissionWidget } from './PermissionWidget'
import { AskUserWidget } from './AskUserWidget'
import { QueueWidget } from './QueueWidget'
import { WidgetHeader } from './WidgetHeader'
import { WidgetBody } from './WidgetBody'
import cardStyles from './ElicitationWidget.module.css'
import styles from './WidgetsPanel.module.css'
import ask from './AskUserWidget.module.css'

export function WidgetsPanel() {
  const currentTabId = activeTabId.value
  // Show only widgets belonging to the active tab. Every widget now carries its
  // source tabId (permission too), so a request arriving for a non-active chat
  // stays scoped to that chat and re-appears when the user switches tabs.
  const widgets = activeWidgets.value.filter(w => {
    const widgetTabId = cardTab(w)
    return !widgetTabId || widgetTabId === currentTabId
  })

  useSignalEffect(watchReceipts)

  const hasQueue = activeLocalQueue.value.length > 0
  const hasWidgets = widgets.length > 0 || hasQueue
  const asking = widgets.some(w => w.type === 'askUser' && !w.closed)
  const panelClass = [styles.panel, hasWidgets && styles.hasWidgets, asking && ask.asking].filter(Boolean).join(' ')

  return (
    <div class={panelClass}>
      {widgets.map(w => {
        const key = JSON.stringify([cardTab(w), w.type, w.requestId])
        if (w.closed) {
          const request = 'request' in w.data ? w.data.request : undefined
          const connector = request && 'connector' in request ? request.connector : undefined
          return <div key={key} class={cardStyles.card} role="status">
            <WidgetHeader icon="fas fa-ban" title={connector ? connectorTitle(connector.name) : request?.toolName || 'Question'} />
            <WidgetBody><div class="widget-message">{connector?.message ?? (request && 'message' in request && request.message)}</div><p>Cancelled: connection lost</p></WidgetBody>
          </div>
        }
        if (w.type === 'elicitation') {
          return (
            <ElicitationWidget
              card={w.data}
              key={key}
              tabId={w.data.tabId}
              request={w.data.request}
              answered={w.resolved}
            />
          )
        }
        if (w.type === 'permission') {
          return (
            <PermissionWidget
              key={key}
              tabId={w.data.tabId}
              request={w.data.request}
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
          return <McpElicitationWidget key={key} data={w.data} />
        }
        return null
      })}
      <QueueWidget />
    </div>
  )
}
