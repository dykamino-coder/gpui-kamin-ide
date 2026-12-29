import { Button } from '../ui/Button'
import type { PermissionDecision, PermissionRequest } from '@kamin/bridge-contracts/types'
import { submitQuestion } from '../../signals/widgets'
import { useBridge } from '../../hooks/useBridge'
import { WidgetHeader } from './WidgetHeader'
import { WidgetBody } from './WidgetBody'
import { WidgetActions } from './WidgetActions'
import { PermissionInputSummary } from './PermissionInputSummary'
import { ExtensionReviewCard } from './ExtensionReviewCard'
import styles from './PermissionWidget.module.css'

const CATEGORY_LABELS: Record<string, string> = {
  'write': 'File Write',
  'shell': 'Shell Command',
  'git': 'Git Operation',
  'read-only': 'File Read',
  'network': 'Network',
  'agent': 'Agent',
  'task': 'Task',
  'team': 'Team',
  'ui': 'UI',
}

interface PermissionWidgetProps {
  tabId: string
  request: PermissionRequest
  answered?: boolean
}

export function PermissionWidget({ tabId, request, answered }: PermissionWidgetProps) {
  const bridge = useBridge()

  const categoryLabel = CATEGORY_LABELS[request.category] || request.category

  // The card stays, disabled, until the tab's host confirms the decision
  // (permission-resolved); a lost answer is not a vanished request.
  function answer(decision: PermissionDecision) {
    if (answered) return
    submitQuestion(tabId, 'permission', request.requestId, () =>
      bridge.respondPermission(request.requestId, decision, tabId))
  }
  const handleAllowOnce = () => answer('allow_once')
  const handleAllowSession = () => answer('allow_session')
  const handleDeny = () => answer('deny')

  if (request.review) {
    return <ExtensionReviewCard key={request.requestId} review={request.review} requestId={request.requestId} answered={answered}
      answer={allow => answer(allow ? 'allow_once' : 'deny')} />
  }

  return (
    <div class={styles.card} role="group" aria-label={`Permission for ${request.toolName}`} data-request-id={request.requestId}>
      <WidgetHeader icon="fas fa-shield-halved" title="Permission Required" typeBadge={categoryLabel} />
      <WidgetBody>
        <div class="widget-message" style="font-weight:600;margin-bottom:0;">
          {request.toolName}
        </div>
        <PermissionInputSummary key={request.requestId} input={request.input} />
      </WidgetBody>
      <WidgetActions>
        <Button variant="primary" class="widget-btn accept" onClick={handleAllowOnce} disabled={answered}>Allow</Button>
        <Button class="widget-btn" onClick={handleAllowSession} disabled={answered}>Always</Button>
        <Button variant="danger" class="widget-btn deny" onClick={handleDeny} disabled={answered}>Deny</Button>
      </WidgetActions>
    </div>
  )
}
