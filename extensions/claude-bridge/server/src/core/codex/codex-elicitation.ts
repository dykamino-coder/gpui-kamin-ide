// An MCP server that ChatGPT runs can ask the person something
// (`elicitation/create`); codex forwards it as `mcpServer/elicitation/request`.
// It goes the way every engine's MCP question goes (pty/mcp-elicitation.ts:
// the session's Elicitation hooks, the chat's card, its ElicitationResult
// hooks), and that answer is codex's answer. codex says when it no longer
// waits (`serverRequest/resolved`): the question is then withdrawn.
import type { McpElicitation, McpElicitationAnswer } from '../types/elicitation'
import type { RequestId } from './protocol'

/** Asks the chat; a withdrawn question (the signal) resolves as cancelled. */
export type AskChat = (request: McpElicitation, signal: AbortSignal) => Promise<McpElicitationAnswer>

type Params = {
  threadId?: unknown
  serverName?: unknown
  mode?: unknown
  message?: unknown
  requestedSchema?: unknown
  url?: unknown
  elicitationId?: unknown
}

const FORM_MODES = new Set(['form', 'openai/form', 'openaiForm'])

/** codex's request as an MCP elicitation, or undefined for a mode the chat
 *  cannot answer (a device verification needs a proof from this machine). */
export function elicitationRequest(params: unknown): McpElicitation | undefined {
  const p = (params ?? {}) as Params
  const serverName = typeof p.serverName === 'string' ? p.serverName : ''
  const common = {
    serverName,
    message: typeof p.message === 'string' ? p.message : '',
    ...(serverName ? { from: serverName } : {}),
    ...(typeof p.elicitationId === 'string' ? { elicitationId: p.elicitationId } : {}),
  }
  if (FORM_MODES.has(String(p.mode))) {
    const schema = p.requestedSchema
    return {
      ...common,
      mode: 'form',
      ...(schema && typeof schema === 'object' && !Array.isArray(schema)
        ? { requestedSchema: schema as Record<string, unknown> }
        : {}),
    }
  }
  if (p.mode === 'url' && typeof p.url === 'string') return { ...common, mode: 'url', url: p.url }
  return undefined
}

/** codex's reply for an MCP answer: accept carries the form's fields (none for a URL). */
export function elicitationAnswer(answer: McpElicitationAnswer, url: boolean): unknown {
  if (answer.action === 'accept') return { action: 'accept', content: url ? null : (answer.content ?? {}), _meta: null }
  return { action: answer.action, content: null, _meta: null }
}

/** The questions one thread has open. */
export class CodexElicitations {
  private readonly open = new Map<string, { withdraw: AbortController; reply: Promise<unknown> }>()

  constructor(private readonly ask: AskChat | undefined) {}

  /** codex's answer, or undefined when this chat cannot ask (no card, or a mode
   *  it cannot answer). A request id that is still open is the same question:
   *  it gets the same answer, and neither a hook nor a card runs twice for it. */
  answer(params: unknown, id: RequestId): Promise<unknown> | undefined {
    const request = this.ask && elicitationRequest(params)
    if (!request || !this.ask) return undefined
    const key = String(id)
    const asked = this.open.get(key)
    if (asked) return asked.reply
    const withdraw = new AbortController()
    const reply = this.ask(request, withdraw.signal)
      .then(
        (answer) => elicitationAnswer(answer, request.mode === 'url'),
        () => ({ action: 'cancel', content: null, _meta: null }),
      )
      .finally(() => {
        if (this.open.get(key)?.withdraw === withdraw) this.open.delete(key)
      })
    this.open.set(key, { withdraw, reply })
    return reply
  }

  /** `serverRequest/resolved`: codex no longer waits for this request. */
  resolved(params: unknown): void {
    const id = (params as { requestId?: unknown } | undefined)?.requestId
    if (id === undefined) return
    this.open.get(String(id))?.withdraw.abort(new Error('resolved by codex'))
  }

  /** The thread ends: every open question is withdrawn. */
  close(): void {
    for (const { withdraw } of this.open.values()) withdraw.abort(new Error('thread closed'))
    this.open.clear()
  }
}
