import { questionTitle } from './question-title'
import { formDraft } from './question-draft'
import type { ElicitationRequest } from '@kamin/bridge-contracts/types'
import { submitQuestion } from '../../signals/widgets'
import { returnTyped, useQuestionLeave } from '../../lib/question-leave'
import { useBridge } from '../../hooks/useBridge'
import { WidgetHeader } from './WidgetHeader'
import { WidgetBody } from './WidgetBody'
import { schemaAnswer, schemaProperties } from './schema-answer'
import { WidgetSchemaForm } from './WidgetSchemaForm'
import { WidgetActions } from './WidgetActions'
import { PlanText } from './PlanText'
import { WidgetButton } from './WidgetButton'
import { ElicitationPermission } from './ElicitationPermission'
import { ConnectorForm } from './ConnectorForm'
import styles from './ElicitationWidget.module.css'

interface ElicitationWidgetProps {
  card?: object
  tabId: string
  request: ElicitationRequest
  answered?: boolean
}

/** A card the server asks the chat to answer: an engine's permission request,
 *  or a question (AskUserQuestion, a plan review, a connector's form). */
export function ElicitationWidget({ tabId, request, answered, card }: ElicitationWidgetProps) {
  const permission = request.permission
  if (permission) return <ElicitationPermission tabId={tabId} request={{ ...request, permission }} answered={answered} />
  // An older server says with the tool's name alone that a connector asks.
  if (request.connector || request.toolName === 'elicitation')
    return <ConnectorQuestion card={card} tabId={tabId} request={request} answered={answered} />
  return <ElicitationQuestion card={card} tabId={tabId} request={request} answered={answered} />
}

type Answer = (action: 'accept' | 'deny' | 'dismiss', content?: Record<string, unknown>) => void

/** Sent once; the card stays, disabled, until the tab's host confirms it
 *  (elicitation-resolved). */
function useAnswer({ tabId, request, answered }: ElicitationWidgetProps): Answer {
  const bridge = useBridge()
  return (action, content) => {
    if (answered) return
    submitQuestion(tabId, 'elicitation', request.requestId, () =>
      bridge.respondElicitation(request.requestId, action, content, tabId))
  }
}

function ConnectorQuestion(props: ElicitationWidgetProps) {
  const { card, request, answered } = props
  const answer = useAnswer(props)
  return <ConnectorForm card={card ?? request} name={request.connector?.name} message={request.connector?.message ?? request.message}
    schema={request.requestedSchema} answered={answered}
    onSubmit={content => answer('accept', content)} onCancel={() => answer('dismiss')} />
}

function ElicitationQuestion(props: ElicitationWidgetProps) {
  const { tabId, request, answered, card } = props
  const answer = useAnswer(props)

  const isAskUser = request.toolName === 'AskUserQuestion' || !request.toolName
  const isPlan = request.toolName === 'ExitPlanMode'

  const icon = isPlan ? 'fas fa-clipboard-list' : 'fas fa-circle-question'
  const title = questionTitle(tabId, isPlan)
  const typeBadge = isPlan ? 'Plan' : 'Question'

  const properties = schemaProperties(request.requestedSchema)
  const hasFields = Object.keys(properties ?? {}).length > 0
  const draft = formDraft(card ?? request)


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

  const leaving = useQuestionLeave(() => {
    returnTyped(tabId, 'elicitation', request.requestId)
    handleDismiss()
  })

  return (
    <div class={styles.card} {...leaving}>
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
