// A connector's question that this client asks itself: the chat that called the
// connector has no Bridge server to ask it, or no such chat is known.
import { useBridge } from '../../hooks/useBridge'
import { chatName } from '../../signals/session-names'
import { tabs } from '../../signals/tabs'
import { settleQuestion, type McpElicitationData } from '../../signals/widgets'
import { ConnectorForm } from './ConnectorForm'

/** A form of no known chat stands in every chat: it says that this chat does
 *  not ask, and which chats may be waiting for the answer. */
function askerNote({ tabId, calledFrom }: McpElicitationData): string | undefined {
  if (tabId) return undefined
  const callers = tabs.value.filter(tab => calledFrom?.includes(tab.id)).map(tab => `«${chatName(tab)}»`)
  return 'The connector asks this, not this chat.' + (callers.length ? ` Chats that use it now: ${callers.join(', ')}.` : '')
}

export function McpElicitationWidget({ data }: { data: McpElicitationData }) {
  const bridge = useBridge()

  function answer(payload: { action: 'accept'; content: Record<string, unknown> } | { action: 'cancel' }) {
    bridge.respondMcpElicitation(data.requestId, payload)
    settleQuestion(data.tabId ?? '', data.requestId, 'mcpElicitation')
  }

  return <ConnectorForm card={data} name={data.serverName} message={data.message} schema={data.requestedSchema} note={askerNote(data)}
    onSubmit={content => answer({ action: 'accept', content })} onCancel={() => answer({ action: 'cancel' })} />
}
