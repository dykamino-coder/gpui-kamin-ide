import { questionTitle } from './question-title'
import { useRef, useEffect } from 'preact/hooks'
import { formDraft } from './question-draft'
import type { ElicitationRequest } from '@kamin/bridge-contracts/types'
import { submitQuestion } from '../../signals/widgets'
import { useBridge } from '../../hooks/useBridge'
import { WidgetHeader } from './WidgetHeader'
import { WidgetBody } from './WidgetBody'
import { schemaAnswer } from './schema-answer'
import { WidgetSchemaField } from './WidgetSchemaField'
import { WidgetActions } from './WidgetActions'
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
  const firstInputRef = useRef<HTMLInputElement | HTMLSelectElement | null>(null)

  const isAskUser = request.toolName === 'AskUserQuestion' || !request.toolName
  const isPlan = request.toolName === 'ExitPlanMode'

  const icon = isPlan ? 'fas fa-clipboard-list' : 'fas fa-circle-question'
  const title = questionTitle(tabId, isPlan)
  const typeBadge = isPlan ? 'Plan' : 'Question'

  // Build field state from schema
  const schema = request.requestedSchema
  const properties = schema && typeof schema === 'object'
    ? ((schema as any).properties as Record<string, any> | undefined)
    : undefined

  const fieldKeys = properties ? Object.keys(properties) : []
  const { fieldValues, simpleResponse } = formDraft(card ?? request)

  useEffect(() => {
    if (firstInputRef.current) {
      firstInputRef.current.focus()
    }
  }, [])

  // Sent once; the card stays, disabled, until the tab's host confirms it
  // (elicitation-resolved).
  function answer(action: 'accept' | 'deny' | 'dismiss', content?: Record<string, unknown>) {
    if (answered) return
    submitQuestion(tabId, 'elicitation', request.requestId, () =>
      bridge.respondElicitation(request.requestId, action, content, tabId))
  }

  function handleAccept() {
    const content = schemaAnswer(properties, fieldValues.value)
    if (!fieldKeys.length && isAskUser) {
      content['response'] = simpleResponse.value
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
        <div class="widget-message">{request.message || 'No message provided'}</div>

        {properties && fieldKeys.map((key, i) => {
          const propSchema = properties[key]
          let fieldType: 'text' | 'enum' | 'boolean' = 'text'
          let options: string[] | undefined

          if (propSchema.enum && Array.isArray(propSchema.enum)) {
            fieldType = 'enum'
            options = propSchema.enum.map(String)
          } else if (propSchema.type === 'boolean') {
            fieldType = 'boolean'
          }

          return (
            <WidgetSchemaField
              key={key}
              label={propSchema.description || key}
              type={fieldType}
              options={options}
              value={fieldValues.value[key] ?? ''}
              onChange={val => {
                fieldValues.value = { ...fieldValues.value, [key]: val }
              }}
            />
          )
        })}

        {fieldKeys.length === 0 && isAskUser && (
          <div class="widget-schema-field">
            <input
              ref={firstInputRef as any}
              type="text"
              placeholder="Type your response..."
              value={simpleResponse.value}
              onInput={e => { simpleResponse.value = (e.target as HTMLInputElement).value }}
              onKeyDown={e => { if (e.key === 'Enter') handleAccept() }}
            />
          </div>
        )}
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
