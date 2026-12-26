// The calls with which an agent asks the person: a question, a plan. A question
// is about its chat and outlives its call, so what it asks is what knows it
// again: in the message that answers it later, and in the card that waits.
import { conversationContent, conversationRecordKind, type ConversationRecord } from './conversation-records.js'
import { lateAnswerKind } from './late-answer.js'
import { stripMcpPrefix } from './mcp-tool-name.js'
import { userText } from './transcript-roles.js'

export interface AskedQuestion { question?: unknown; [field: string]: unknown }

/** What a call or its card asks; '' when it does not say. */
export interface Asked {
  kind: 'question' | 'plan'
  text: string
}

/** The questions of an AskUserQuestion call. */
export function askedQuestions(input: unknown): AskedQuestion[] {
  let questions = (input as { questions?: unknown } | undefined)?.questions
  // Some CLI calls encode the entire list as JSON.
  if (typeof questions === 'string') try { questions = JSON.parse(questions) } catch { questions = undefined }
  return (Array.isArray(questions) ? questions as AskedQuestion[] : [input as AskedQuestion]).filter(Boolean)
}

const KINDS: Readonly<Record<string, Asked['kind']>> = { AskUserQuestion: 'question', ExitPlanMode: 'plan' }
/** Enough of a text to know it again in the message that quotes it. */
const QUOTED = 200

/** The question or the plan with this input. */
export function asked(kind: Asked['kind'], input: unknown): Asked {
  const text = kind === 'plan' ? (input as { plan?: unknown } | undefined)?.plan : askedQuestions(input)[0]?.question
  return { kind, text: typeof text === 'string' ? text.trim().slice(0, QUOTED) : '' }
}

/** What this content block asks; undefined: it is no such call. */
export function askedBy(block: { type?: unknown; name?: unknown; input?: unknown }): Asked | undefined {
  const kind = block.type === 'tool_use' && typeof block.name === 'string' ? KINDS[stripMcpPrefix(block.name)] : undefined
  return kind && asked(kind, block.input)
}

/** A message of the person that answers no earlier question. */
export function movesOn(row: ConversationRecord): boolean {
  return conversationRecordKind(row) === 'human' && !lateAnswerKind(userText(conversationContent(row)))
}

/** Whether the person went on to something else after the last call that asked
 *  this; undefined: the rows, in the order of the chat, do not hold the call. */
export function wentOn(rows: readonly ConversationRecord[], { kind, text }: Asked): boolean | undefined {
  let moved = false
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!
    if (row.type !== 'assistant') {
      moved ||= movesOn(row)
      continue
    }
    const content = row.message?.content
    if (!Array.isArray(content)) continue
    const same = content.some((block) => {
      const call = askedBy(block)
      return call?.kind === kind && (call.text === text || call.text === '')
    })
    if (same) return moved
  }
  return undefined
}
