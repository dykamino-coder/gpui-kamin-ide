// The questions and plans of a chat whose call ended before the person decided.
// Their answer came later as a message, so the row of the call shows no failure.
import type { ChatBlock, ChatRow } from './chat-row.js'
import type { ToolResult, ToolResultMap } from './tool-results.js'
import { lateAnswerKind } from '../session/late-answer.js'
import { stripMcpPrefix } from '../session/mcp-tool-name.js'

export interface AskedQuestion { question?: unknown; [field: string]: unknown }

/** The questions of an AskUserQuestion call. */
export function askedQuestions(input: unknown): AskedQuestion[] {
  let questions = (input as { questions?: unknown } | undefined)?.questions
  // Some CLI calls encode the entire list as JSON.
  if (typeof questions === 'string') try { questions = JSON.parse(questions) } catch { questions = undefined }
  return (Array.isArray(questions) ? questions as AskedQuestion[] : [input as AskedQuestion]).filter(Boolean)
}

const KINDS: Readonly<Record<string, 'question' | 'plan'>> = { AskUserQuestion: 'question', ExitPlanMode: 'plan' }
/** Enough of a text to know it again in the message that quotes it. */
const QUOTED = 200
const UNANSWERED = 'Not answered before the chat stopped.'

function quoted(kind: 'question' | 'plan', input: unknown): string {
  const text = kind === 'plan' ? (input as { plan?: unknown } | undefined)?.plan : askedQuestions(input)[0]?.question
  return typeof text === 'string' ? text.trim().slice(0, QUOTED) : ''
}

export class AskedQuestions {
  private readonly calls = new Map<string, { kind: 'question' | 'plan'; text: string }>()
  private readonly answers = { question: new Set<string>(), plan: new Set<string>() }

  read(row: ChatRow): void {
    const content = row.message?.content
    if (row.type === 'assistant') {
      if (Array.isArray(content)) for (const block of content as ChatBlock[]) this.readCall(block)
    } else if (row.type === 'user') {
      if (typeof content === 'string') this.readMessage(content)
      else if (Array.isArray(content)) for (const block of content as ChatBlock[]) if (typeof block.text === 'string') this.readMessage(block.text)
    }
  }

  /** What was read from the rows that follow the ones read here. */
  append(later: AskedQuestions): void {
    for (const [id, call] of later.calls) this.calls.set(id, call)
    for (const kind of ['question', 'plan'] as const) for (const text of later.answers[kind]) this.answers[kind].add(text)
  }

  /** `replace` gets what the result of each such call is by now, when it changed. */
  settle(results: ToolResultMap, replace: (id: string, result: ToolResult) => void): void {
    for (const [id, { kind, text }] of this.calls) {
      const result = results.get(id)
      if (!result?.isError && !result?.unfinished) continue
      if ([...this.answers[kind]].some(message => message.includes(text))) {
        replace(id, { content: '', isError: false, answeredLater: true })
      } else if (result.unfinished && result.content !== UNANSWERED) {
        replace(id, { ...result, content: UNANSWERED })
      }
    }
  }
  private readCall(block: ChatBlock): void {
    if (block.type !== 'tool_use' || !block.id) return
    const kind = KINDS[stripMcpPrefix(block.name ?? '')]
    if (kind) this.calls.set(block.id, { kind, text: quoted(kind, block.input) })
  }

  private readMessage(text: string): void {
    const kind = lateAnswerKind(text)
    if (kind) this.answers[kind].add(text)
  }
}
