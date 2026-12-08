import { useSignalEffect } from '@preact/signals'
import { activeWidgets } from '../../signals/widgets'
import { activeTabId } from '../../signals/tabs'
import { activeLocalQueue } from '../../signals/queue'
import { ElicitationWidget } from './ElicitationWidget'
import { McpElicitationWidget, type McpElicitationData } from './McpElicitationWidget'
import { PermissionWidget } from './PermissionWidget'
import { AskUserWidget } from './AskUserWidget'
import { QueueWidget } from './QueueWidget'
import type { ElicitationRequest, PermissionRequest } from '../../../shared/types'
import styles from './WidgetsPanel.module.css'

const RECEIPT_WAIT_MS = 30_000

export function WidgetsPanel() {
  const currentTabId = activeTabId.value
  // Show only widgets belonging to the active tab. Every widget now carries its
  // source tabId (permission too), so a request arriving for a non-active chat
  // stays scoped to that chat and re-appears when the user switches tabs.
  const widgets = activeWidgets.value.filter(w => {
    const widgetTabId = w.data?.tabId
    return !widgetTabId || widgetTabId === currentTabId
  })

  // An answered card waits for its recipient's receipt. If none comes (the
  // answer was lost on the way), the card becomes answerable again instead of
  // disappearing: the question is still open as far as this view knows.
  useSignalEffect(() => {
    if (!activeWidgets.value.some(w => w.resolved)) return
    const timer = setTimeout(() => {
      activeWidgets.value = activeWidgets.value.map(w => w.resolved ? { ...w, resolved: false } : w)
    }, RECEIPT_WAIT_MS)
    return () => clearTimeout(timer)
  })

  const hasQueue = activeLocalQueue.value.length > 0
  const hasWidgets = widgets.length > 0 || hasQueue
  const panelClass = [styles.panel, hasWidgets ? styles.hasWidgets : ''].filter(Boolean).join(' ')

  return (
    <div class={panelClass}>
      {widgets.map(w => {
        if (w.type === 'elicitation') {
          return (
            <ElicitationWidget
              key={`${w.type}:${w.requestId}`}
              tabId={w.data.tabId}
              request={w.data.request as ElicitationRequest}
              answered={w.resolved}
            />
          )
        }
        if (w.type === 'permission') {
          return (
            <PermissionWidget
              key={`${w.type}:${w.requestId}`}
              tabId={w.data.tabId}
              request={w.data.request as PermissionRequest}
              answered={w.resolved}
            />
          )
        }
        if (w.type === 'askUser') {
          return (
            <AskUserWidget
              key={`${w.type}:${w.requestId}`}
              tabId={w.data.tabId}
              data={w.data.data}
              answered={w.resolved}
            />
          )
        }
        if (w.type === 'mcpElicitation') {
          return <McpElicitationWidget key={`${w.type}:${w.requestId}`} data={w.data as McpElicitationData} />
        }
        return null
      })}
      <QueueWidget />
    </div>
  )
}
