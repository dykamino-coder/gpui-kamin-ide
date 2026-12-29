// The question of a connector (MCP `elicitation/create`). It has one look,
// whichever way it came: through the chat's Bridge server or from this client.
import { formDraft } from './question-draft'
import { WidgetHeader } from './WidgetHeader'
import { WidgetBody } from './WidgetBody'
import { schemaAnswer, schemaProperties } from './schema-answer'
import { WidgetSchemaForm } from './WidgetSchemaForm'
import { WidgetActions } from './WidgetActions'
import { WidgetButton } from './WidgetButton'
import { useQuestionLeave } from '../../lib/question-leave'
import styles from './ElicitationWidget.module.css'

export const connectorTitle = (name?: string): string => name ? `MCP: ${name}` : 'MCP server request'

interface ConnectorFormProps {
  /** Keeps what the person typed while the form is off the screen. */
  card: object
  name?: string
  message?: string
  schema?: unknown
  /** Who asks, where that is not the chat the form stands in. */
  note?: string
  answered?: boolean
  onSubmit(content: Record<string, unknown>): void
  onCancel(): void
}

export function ConnectorForm({ card, name, message, schema, note, answered, onSubmit, onCancel }: ConnectorFormProps) {
  const properties = schemaProperties(schema)
  const draft = formDraft(card)

  function submit() {
    if (answered) return
    const content = schemaAnswer(properties, draft.fieldValues.value)
    // A question without fields takes one free answer.
    if (!Object.keys(properties ?? {}).length) content['answer'] = draft.simpleResponse.value
    onSubmit(content)
  }

  const leaving = useQuestionLeave(() => { if (!answered) onCancel() }, card)

  return (
    <div class={styles.card} {...leaving}>
      <WidgetHeader icon="fas fa-plug" title={connectorTitle(name)} typeBadge="Input" />
      <WidgetBody>
        {note && <p class={styles.asker}>{note}</p>}
        <div class="widget-message">{message || 'The MCP server is requesting input'}</div>
        <WidgetSchemaForm properties={properties} draft={draft} onSubmit={submit} />
      </WidgetBody>
      <WidgetActions>
        <WidgetButton variant="accept" label="Submit" onClick={submit} disabled={answered} />
        <WidgetButton variant="dismiss" label="Cancel" onClick={onCancel} disabled={answered} />
      </WidgetActions>
    </div>
  )
}
