import { Button } from '../ui/Button'
import type { ElicitationRequest } from '@kamin/bridge-contracts/types'
import { submitQuestion } from '../../signals/widgets'
import { useBridge } from '../../hooks/useBridge'
import { WidgetHeader } from './WidgetHeader'
import { WidgetBody } from './WidgetBody'
import { WidgetActions } from './WidgetActions'
import { PermissionInputSummary } from './PermissionInputSummary'
import styles from './PermissionWidget.module.css'

interface ElicitationPermissionProps {
  tabId: string
  request: ElicitationRequest & { permission: NonNullable<ElicitationRequest['permission']> }
  answered?: boolean
}

/** An engine's own permission request (a command, an edit), answered here as
 *  in its terminal dialog: Allow, Always when the engine offers it, Deny. */
export function ElicitationPermission({ tabId, request, answered }: ElicitationPermissionProps) {
  const bridge = useBridge()
  // Sent once; the card stays, disabled, until the tab's host confirms it.
  function answer(action: 'accept' | 'deny', content?: Record<string, unknown>) {
    if (answered) return
    submitQuestion(tabId, 'elicitation', request.requestId, () =>
      bridge.respondElicitation(request.requestId, action, content, tabId))
  }
  return (
    <div class={styles.card}>
      <WidgetHeader icon="fas fa-shield-halved" title="Permission Required" />
      <WidgetBody>
        <div class="widget-message" style="font-weight:600;margin-bottom:0;">{request.toolName}</div>
        {request.permission.reason && <div class="widget-message" style="margin-bottom:0;">{request.permission.reason}</div>}
        <PermissionInputSummary input={request.permission.input} />
      </WidgetBody>
      <WidgetActions>
        <Button variant="primary" class="widget-btn accept" onClick={() => answer('accept', {})} disabled={answered}>Allow</Button>
        {request.permission.always && (
          <Button class="widget-btn" onClick={() => answer('accept', { always: true })} disabled={answered}>Always</Button>
        )}
        <Button variant="danger" class="widget-btn deny" onClick={() => answer('deny')} disabled={answered}>Deny</Button>
      </WidgetActions>
    </div>
  )
}
