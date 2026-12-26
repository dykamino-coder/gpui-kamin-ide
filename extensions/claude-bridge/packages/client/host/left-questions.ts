// The questions a chat asked and nobody answered before its tab closed. The
// session is over, but the question is about the chat: it waits here, and the
// chat shows it again in its next tab. Only an answer, or the end of the chat,
// takes it away. A permission or a form dies with the call that asked for it.
import { PLAN_TOOL } from '@kamin/bridge-contracts/plan-approval'
import type { QuestionFrame } from '../session/question-ledger.js'

/** A question's card, as every page of its tab got it. */
export interface LeftQuestion {
  channel: 'ask-user-question' | 'elicitation-request'
  card: { requestId: string; [field: string]: unknown }
}

/** Where a host keeps them between its starts. */
export interface LeftQuestionStore {
  load(): unknown
  save(chats: Record<string, LeftQuestion[]>): void
}

/** The chats of the longest standing questions go first. */
const CHAT_LIMIT = 200
const RECEIPTS = new Set(['ask-user-resolved', 'elicitation-resolved'])

function leftQuestion(channel: unknown, card: unknown): LeftQuestion | undefined {
  const { requestId, toolName } = (card ?? {}) as Record<string, unknown>
  if (typeof requestId !== 'string') return
  if (channel === 'ask-user-question' || (channel === 'elicitation-request' && toolName === PLAN_TOOL))
    return { channel, card: card as LeftQuestion['card'] }
}

const present = <T>(value: T | undefined): value is T => value !== undefined

export class LeftQuestions {
  private stored: Map<string, LeftQuestion[]> | undefined

  constructor(private readonly store: LeftQuestionStore) {}

  private get chats(): Map<string, LeftQuestion[]> {
    if (this.stored) return this.stored
    const saved = Object.entries((this.store.load() ?? {}) as Record<string, unknown>)
    return this.stored = new Map(saved.map(([chat, questions]) =>
      [chat, (Array.isArray(questions) ? questions : []).map((q) => leftQuestion(q?.channel, q?.card)).filter(present)]))
  }

  /** The tab of `chat` closed with these cards open. */
  leave(chat: string, open: readonly QuestionFrame[]): void {
    const questions = open.map(({ channel, args }) => leftQuestion(channel, args[1])).filter(present)
    if (!questions.length) return this.forget(chat)
    this.chats.delete(chat)
    this.chats.set(chat, questions)
    for (const oldest of this.chats.keys()) {
      if (this.chats.size <= CHAT_LIMIT) break
      this.chats.delete(oldest)
    }
    this.save()
  }

  /** What the chat still asks. It stays here until it is answered: a host may stop before that. */
  of(chat: string): readonly LeftQuestion[] {
    return this.chats.get(chat) ?? []
  }

  /** Every host→page event passes here: a receipt says that the question was answered. */
  observe(channel: string, args: readonly unknown[]): void {
    if (!RECEIPTS.has(channel)) return
    const { requestId } = (args[1] ?? {}) as { requestId?: unknown }
    for (const [chat, questions] of this.chats) {
      const rest = questions.filter(({ card }) => card.requestId !== requestId)
      if (rest.length === questions.length) continue
      if (rest.length) this.chats.set(chat, rest)
      else this.chats.delete(chat)
      this.save()
    }
  }

  /** The chat was deleted. */
  forget(chat: string): void {
    if (this.chats.delete(chat)) this.save()
  }

  private save(): void {
    this.store.save(Object.fromEntries(this.chats))
  }
}
