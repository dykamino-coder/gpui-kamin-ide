// An MCP server that ChatGPT runs can ask the person something
// (`elicitation/create`); codex forwards it as `mcpServer/elicitation/request`.
// It goes on the chat's question card, as the same request from Claude does,
// and the card's answer is codex's answer. codex says when it no longer waits
// (`serverRequest/resolved`): the card is then withdrawn.
import type { ElicitationResult } from '../types/elicitation'
import type { RequestId } from './protocol'

export interface ChatQuestion {
  message: string
  requestedSchema?: Record<string, unknown>
}

/** Asks the chat; rejects when the signal withdraws the question. */
export type AskChat = (question: ChatQuestion, signal: AbortSignal) => Promise<ElicitationResult>

type Params = {
  threadId?: unknown
  serverName?: unknown
  mode?: unknown
  message?: unknown
  requestedSchema?: unknown
  url?: unknown
}

const FORM_MODES = new Set(['form', 'openai/form', 'openaiForm'])

/** The card's question for an elicitation, or undefined for a mode the chat
 *  cannot answer (a device verification needs a proof from this machine). */
export function elicitationQuestion(params: unknown): (ChatQuestion & { url: boolean }) | undefined {
  const p = (params ?? {}) as Params
  const message = typeof p.message === 'string' ? p.message : ''
  const from = typeof p.serverName === 'string' && p.serverName ? `${p.serverName}: ` : ''
  if (FORM_MODES.has(String(p.mode))) {
    const schema = p.requestedSchema
    return {
      message: from + message,
      url: false,
      ...(schema && typeof schema === 'object' && !Array.isArray(schema)
        ? { requestedSchema: schema as Record<string, unknown> }
        : {}),
    }
  }
  if (p.mode === 'url' && typeof p.url === 'string') return { message: `${from}${message}\n${p.url}`, url: true }
  return undefined
}

/** codex's answer for the card's: accept with its fields, Deny declines, Dismiss cancels. */
export function elicitationAnswer(result: ElicitationResult, url: boolean): unknown {
  if (result.action === 'accept') return { action: 'accept', content: url ? null : (result.content ?? {}), _meta: null }
  return { action: result.action === 'deny' ? 'decline' : 'cancel', content: null, _meta: null }
}

export const DECLINED = { action: 'decline', content: null, _meta: null }

/** The questions one thread has open on the chat's card. */
export class CodexElicitations {
  private readonly open = new Map<string, AbortController>()

  constructor(private readonly ask: AskChat | undefined) {}

  /** codex's answer, or undefined when this chat cannot ask (no card, or a mode it cannot answer). */
  answer(params: unknown, id: RequestId): Promise<unknown> | undefined {
    const question = this.ask && elicitationQuestion(params)
    if (!question || !this.ask) return undefined
    const key = String(id)
    this.open.get(key)?.abort(new Error('asked again'))
    const withdraw = new AbortController()
    this.open.set(key, withdraw)
    const { url, ...card } = question
    return this.ask(card, withdraw.signal)
      .then(
        (result) => elicitationAnswer(result, url),
        () => ({ action: 'cancel', content: null, _meta: null }),
      )
      .finally(() => {
        if (this.open.get(key) === withdraw) this.open.delete(key)
      })
  }

  /** `serverRequest/resolved`: codex no longer waits for this request. */
  resolved(params: unknown): void {
    const id = (params as { requestId?: unknown } | undefined)?.requestId
    if (id === undefined) return
    this.open.get(String(id))?.abort(new Error('resolved by codex'))
  }

  /** The thread ends: every open card is withdrawn. */
  close(): void {
    for (const withdraw of this.open.values()) withdraw.abort(new Error('thread closed'))
    this.open.clear()
  }
}
