// An MCP server's question (`elicitation/create`) in the chat of an engine
// whose questions Bridge carries: its Elicitation hooks first, then the chat's
// card, then its ElicitationResult hooks on the person's answer. One path for
// every engine; an adapter only turns its own request into McpElicitation and
// the answer into its own reply. On an engine that runs these hooks itself no
// declaration is Bridge's, so the same path only shows the card.
import type { PtySession } from '../types/pty'
import type { ElicitationResult, McpElicitation, McpElicitationAnswer } from '../types/elicitation'
import { engineDescriptor, engineOrLegacy } from '../engine/engines'
import { elicitationHook, elicitationResultHook, WITHDRAWN, type ElicitationSource } from '../hooks/elicitation-hooks'
import { askInChat } from './chat-elicitation'

const CANCEL: McpElicitationAnswer = { action: 'cancel' }

/** What the card shows: the question, and the link of a URL request. */
function cardText({ message, mode, url }: McpElicitation): string {
  return mode === 'url' && url ? `${message}\n${url}` : message
}

/** The card's answer in MCP's words; a URL request carries no values. */
function fromCard(result: ElicitationResult, mode: McpElicitation['mode']): McpElicitationAnswer {
  if (result.action !== 'accept') return { action: result.action === 'deny' ? 'decline' : 'cancel' }
  return mode === 'form' && result.content ? { action: 'accept', content: result.content } : { action: 'accept' }
}

/** The answer to the MCP server. A request that ends before it (the signal:
 *  the engine no longer waits, or its connection is gone) is cancelled: its
 *  card is withdrawn and no ElicitationResult hook runs for it. */
export async function elicitInChat(
  session: PtySession,
  request: McpElicitation,
  signal: AbortSignal,
  source: ElicitationSource = 'engine',
): Promise<McpElicitationAnswer> {
  const hooked = await elicitationHook(session, request, signal, source)
  if (hooked === WITHDRAWN) return CANCEL
  if (hooked) return hooked
  const { from } = request
  const text = cardText(request)
  // A client that does not read `connector` learns from the message who asks.
  const message = from ? `${from}: ${text}` : text
  let result: ElicitationResult
  try {
    result = await askInChat(
      session,
      {
        toolName: 'elicitation',
        message,
        requestedSchema: request.requestedSchema,
        connector: { ...(from ? { name: from } : {}), message: text },
      },
      signal,
      // The engine waits for the user's answer: Notification (elicitation_dialog).
      { notificationType: 'elicitation_dialog', message },
    )
  } catch {
    return CANCEL
  }
  const answer = await elicitationResultHook(session, request, fromCard(result, request.mode), signal, source)
  return answer === WITHDRAWN ? CANCEL : answer
}

/** The name the session's engine knows the Bridge MCP gateway by (`bridge`
 *  in `mcp__bridge__Read`): the server name of a request the gateway receives. */
function gatewayServerName(session: PtySession): string {
  return engineDescriptor(engineOrLegacy(session.engine))
    .mcpToolPrefix.replace(/^mcp_+/, '')
    .replace(/_+$/, '')
}

/** `elicitation/create` received by the gateway itself, answered in the words
 *  its route has always returned (accept, deny, dismiss). Throws when the
 *  request was withdrawn, as the card alone did. */
export async function gatewayElicitation(
  session: PtySession,
  params: {
    message: string
    requestedSchema?: Record<string, unknown>
    mode?: unknown
    url?: unknown
    elicitationId?: unknown
  },
  signal: AbortSignal,
): Promise<ElicitationResult> {
  const url = params.mode === 'url' && typeof params.url === 'string' ? params.url : undefined
  const answer = await elicitInChat(
    session,
    {
      serverName: gatewayServerName(session),
      mode: url ? 'url' : 'form',
      message: params.message,
      ...(url ? { url } : { requestedSchema: params.requestedSchema }),
      ...(typeof params.elicitationId === 'string' ? { elicitationId: params.elicitationId } : {}),
    },
    signal,
  )
  if (signal.aborted) throw signal.reason
  if (answer.action !== 'accept') return { action: answer.action === 'decline' ? 'deny' : 'dismiss' }
  return answer.content ? { action: 'accept', content: answer.content } : { action: 'accept' }
}
