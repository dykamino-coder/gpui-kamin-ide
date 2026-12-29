// Open question cards (permission, elicitation, AskUserQuestion, plan approval)
// as the host saw them. The host, not the page, is the source of truth: a page
// that reloads, or that was hidden when a card was sent, gets every card that
// still waits for its answer from here.

import type { StandingQuestion } from '@kamin/bridge-contracts/api-prompts'

export type QuestionFrame = { kind: 'event'; channel: string; args: unknown[] }

const QUESTIONS = new Set(['permission-request', 'elicitation-request', 'ask-user-question', 'mcp-elicitation-request'])
/** Each answer channel names the question kind it answers and where its tab is. */
const ANSWERS: Record<string, { question: string; tabArg: number }> = {
  'permission-response': { question: 'permission-request', tabArg: 2 },
  'elicitation-response': { question: 'elicitation-request', tabArg: 3 },
  'ask-user-response': { question: 'ask-user-question', tabArg: 2 },
}
/** Receipts of the recipient: the question left it (answered, cancelled, unknown). */
const RECEIPTS: Record<string, string> = {
  'permission-resolved': 'permission-request',
  'elicitation-resolved': 'elicitation-request',
  'ask-user-resolved': 'ask-user-question',
}
/** An answer its chat did not take reopens the question of this kind. */
const UNDELIVERED: Record<string, string> = { askUser: 'ask-user-question', elicitation: 'elicitation-request' }

export const QUESTION_CHANNELS: ReadonlySet<string> = QUESTIONS

type Question = { frame: QuestionFrame; kind: string; tabId: string | null; requestId: string; answered: boolean }

/** Pending question cards, keyed by kind, tab and request id: ids of different
 *  sessions can repeat. A card is kept until its recipient's receipt. */
export class QuestionLedger {
  private questions = new Map<string, Question>()
  /** Which cards wait for an answer (`open`) may have changed. */
  onChange: () => void = () => {}

  /** `resolved`: a card left the ledger (its receipt, its tab closed). */
  constructor(private resolved: (requestId: string, tabId: string | null, kind: string) => void = () => {}) {}

  /** Every host→page event passes here. */
  observe(channel: string, args: readonly unknown[]): void {
    if (QUESTIONS.has(channel)) {
      // A connector's form names its chat itself, when one called the connector.
      const form = channel === 'mcp-elicitation-request'
      const request = (form ? args[0] : args[1]) as { requestId?: unknown; tabId?: unknown } | undefined
      const owner = form ? request?.tabId : args[0]
      const tabId = typeof owner === 'string' ? owner : null
      if (request && typeof request.requestId === 'string')
        this.questions.set(questionKey(channel, tabId, request.requestId),
          { frame: { kind: 'event', channel, args: [...args] }, kind: channel, tabId, requestId: request.requestId, answered: false })
      this.onChange()
    }
    const data = args[1] as { requestId?: unknown; kind?: unknown; status?: unknown } | undefined
    const tab = typeof args[0] === 'string' ? args[0] : null
    if (RECEIPTS[channel] && typeof data?.requestId === 'string') this.resolve(questionKey(RECEIPTS[channel], tab, data.requestId))
    const reopens = channel === 'question-undelivered' && typeof data?.kind === 'string' ? UNDELIVERED[data.kind] : undefined
    if (reopens && typeof data?.requestId === 'string') {
      const question = this.questions.get(questionKey(reopens, tab, data.requestId))
      if (question) question.answered = false
      this.onChange()
    }
    if (channel === 'mcp-activity' && typeof data?.requestId === 'string' && data.status !== 'pending'
        && (data.status === 'completed' || data.status === 'denied'))
      this.resolve(questionKey('permission-request', args[0], data.requestId))
    if (channel === 'tab:closed') this.forgetTab(args[0])
    if (channel === 'mcp-elicitation-resolved')
      for (const [key, question] of this.questions) if (question.kind === 'mcp-elicitation-request' && question.requestId === args[0]) this.resolve(key)
  }

  /** A page answered. The first answer to a pending question goes to its
   *  recipient and keeps the card out of later replays until the receipt; a
   *  repeated answer, from this page or another, returns false. Without a tab
   *  (an older client) the answer belongs to the one question of that id.
   *  Channels that answer nothing return true. */
  answer(channel: string, args: readonly unknown[]): boolean {
    if (ANSWERS[channel]) {
      const { question, tabArg } = ANSWERS[channel]
      return this.mark(question, typeof args[tabArg] === 'string' ? args[tabArg] as string : undefined, args[0])
    }
    if (channel.startsWith('mcp-elicitation-response:'))
      return this.mark('mcp-elicitation-request', undefined, channel.slice('mcp-elicitation-response:'.length))
    return true
  }

  /** The cards still waiting for an answer, oldest first. */
  open(): QuestionFrame[] {
    return [...this.questions.values()].filter(question => !question.answered).map(question => question.frame)
  }

  /** Which cards have no receipt yet, answered or not. */
  standing(): StandingQuestion[] {
    return [...this.questions.values()].map(({ kind, tabId, requestId }) => [kind, tabId, requestId])
  }

  /** The cards of one tab without a receipt: open ones, and those whose answer nobody has taken yet. */
  unsettled(tabId: string): QuestionFrame[] {
    return [...this.questions.values()].filter(question => question.tabId === tabId).map(question => question.frame)
  }

  forgetTab(tabId: unknown): void {
    for (const [key, question] of this.questions) if (question.tabId === tabId) this.resolve(key)
  }

  // Disconnecting chats leaves the forms of live MCP servers that no chat called.
  forgetSessions(): void {
    for (const [key, question] of this.questions) if (question.tabId !== null) this.resolve(key)
  }

  private mark(kind: string, tabId: string | null | undefined, requestId: unknown): boolean {
    if (typeof requestId !== 'string') return false
    const question = tabId !== undefined ? this.questions.get(questionKey(kind, tabId, requestId))
      : uniqueQuestionOwner(this.questions.values(), q => q.kind === kind && q.requestId === requestId)
    if (!question || question.answered) return false
    question.answered = true
    this.onChange()
    return true
  }

  private resolve(key: string): void {
    const question = this.questions.get(key)
    if (!question) return
    this.questions.delete(key)
    this.resolved(question.requestId, question.tabId, question.kind)
    this.onChange()
  }
}

// Older clients omit the tab. Refuse an ambiguous answer before changing
// any card or connection, even if one recipient is still awaiting a receipt.
export function uniqueQuestionOwner<T>(candidates: Iterable<T>, owns: (candidate: T) => boolean): T | undefined {
  let owner: T | undefined
  for (const candidate of candidates) {
    if (!owns(candidate)) continue
    if (owner !== undefined) return undefined
    owner = candidate
  }
  return owner
}

function questionKey(channel: string, tabId: unknown, requestId: string): string {
  return JSON.stringify([channel, typeof tabId === 'string' ? tabId : null, requestId])
}
