import { questionTitle } from './question-title'
import { formDraft } from './question-draft'
import type { ElicitationRequest } from '@kamin/bridge-contracts/types'
import { submitQuestion } from '../../signals/widgets'
import { useBridge } from '../../hooks/useBridge'
import { WidgetHeader } from './WidgetHeader'
import { WidgetBody } from './WidgetBody'
import { schemaAnswer, schemaProperties } from './schema-answer'
import { WidgetSchemaForm } from './WidgetSchemaForm'
import { WidgetActions } from './WidgetActions'
import { PlanText } from './PlanText'
import { WidgetButton } from './WidgetButton'
import { ElicitationPermission } from './ElicitationPermission'
import styles from './ElicitationWidget.module.css'

interface ElicitationWidgetProps {
  card?: object
  tabId: string
  request: ElicitationRequest
  answered?: boolean
}

/** A card the server asks the chat to answer: an engine's permission request,
 *  or a question (AskUserQuestion, a plan review, an MCP elicitation). */
export function ElicitationWidget({ tabId, request, answered, card }: ElicitationWidgetProps) {
  const permission = request.permission
  return permission
    ? <ElicitationPermission tabId={tabId} request={{ ...request, permission }} answered={answered} />
    : <ElicitationQuestion card={card} tabId={tabId} request={request} answered={answered} />
}

function ElicitationQuestion({ tabId, request, answered, card }: ElicitationWidgetProps) {
  const bridge = useBridge()

  const isAskUser = request.toolName === 'AskUserQuestion' || !request.toolName
  const isPlan = request.toolName === 'ExitPlanMode'

  const icon = isPlan ? 'fas fa-clipboard-list' : 'fas fa-circle-question'
  const title = questionTitle(tabId, isPlan)
  const typeBadge = isPlan ? 'Plan' : 'Question'

  const properties = schemaProperties(request.requestedSchema)
  const hasFields = Object.keys(properties ?? {}).length > 0
  const draft = formDraft(card ?? request)

  // Sent once; the card stays, disabled, until the tab's host confirms it
  // (elicitation-resolved).
  function answer(action: 'accept' | 'deny' | 'dismiss', content?: Record<string, unknown>) {
    if (answered) return
    submitQuestion(tabId, 'elicitation', request.requestId, () =>
      bridge.respondElicitation(request.requestId, action, content, tabId))
  }

  function handleAccept() {
    const content = schemaAnswer(properties, draft.fieldValues.value)
    if (!hasFields && isAskUser) {
      content['response'] = draft.simpleResponse.value
    }
    answer('accept', content)
  }

  function handleDeny() {
    answer('deny')
  }

  function handleDismiss() {
    answer('dismiss')
  }

  return (
    <div class={styles.card}>
      <WidgetHeader icon={icon} title={title} typeBadge={typeBadge} />
      <WidgetBody>
        {isPlan
          ? <PlanText plan={request.message} />
          : <div class="widget-message">{request.message || 'No message provided'}</div>}
        <WidgetSchemaForm properties={properties} draft={draft} freeText={isAskUser} onSubmit={handleAccept} />
      </WidgetBody>
      <WidgetActions>
        <WidgetButton
          variant="accept"
          label={isPlan ? 'Approve' : 'Submit'}
          onClick={handleAccept}
          disabled={answered}
        />
        <WidgetButton
          variant="deny"
          label={isPlan ? 'Reject' : 'Deny'}
          onClick={handleDeny}
          disabled={answered}
        />
        <WidgetButton
          variant="dismiss"
          label="Dismiss"
          onClick={handleDismiss}
          disabled={answered}
        />
      </WidgetActions>
    </div>
  )
}
