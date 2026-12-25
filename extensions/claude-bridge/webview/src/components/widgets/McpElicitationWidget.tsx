// Server-initiated MCP elicitation (`elicitation/create`) rendered as a
// NON-BLOCKING widget. Previously this used native `window.prompt`, which froze
// the whole renderer thread until dismissed. Reuses the same schema-form
// primitives as the CLI ElicitationWidget but responds over the MCP channel
// (`respondMcpElicitation`, action accept|cancel) instead of respondElicitation.
import { formDraft } from './question-draft'
import { settleQuestion } from '../../signals/widgets'
import { useBridge } from '../../hooks/useBridge'
import { WidgetHeader } from './WidgetHeader'
import { WidgetBody } from './WidgetBody'
import { schemaAnswer, schemaProperties } from './schema-answer'
import { WidgetSchemaForm } from './WidgetSchemaForm'
import { WidgetActions } from './WidgetActions'
import { WidgetButton } from './WidgetButton'
import styles from './ElicitationWidget.module.css'

export interface McpElicitationData {
  requestId: string
  serverName?: string
  message?: string
  requestedSchema?: unknown
}

export function McpElicitationWidget({ data }: { data: McpElicitationData }) {
  const bridge = useBridge()

  const properties = schemaProperties(data.requestedSchema)
  const hasFields = Object.keys(properties ?? {}).length > 0
  const draft = formDraft(data)

  function dismissCard() {
    settleQuestion('', data.requestId, 'mcpElicitation')
  }

  function handleAccept() {
    const content = schemaAnswer(properties, draft.fieldValues.value)
    if (!hasFields) {
      // No schema → free-text under a conventional `answer` key (mirrors the
      // former prompt's JSON-or-string fallback).
      content['answer'] = draft.simpleResponse.value
    }
    bridge.respondMcpElicitation(data.requestId, { action: 'accept', content })
    dismissCard()
  }

  function handleCancel() {
    bridge.respondMcpElicitation(data.requestId, { action: 'cancel' })
    dismissCard()
  }

  const title = data.serverName ? `MCP: ${data.serverName}` : 'MCP server request'

  return (
    <div class={styles.card}>
      <WidgetHeader icon="fas fa-plug" title={title} typeBadge="Input" />
      <WidgetBody>
        <div class="widget-message">{data.message || 'The MCP server is requesting input'}</div>
        <WidgetSchemaForm properties={properties} draft={draft} onSubmit={handleAccept} />
      </WidgetBody>
      <WidgetActions>
        <WidgetButton variant="accept" label="Submit" onClick={handleAccept} />
        <WidgetButton variant="dismiss" label="Cancel" onClick={handleCancel} />
      </WidgetActions>
    </div>
  )
}
