// A question or a plan as one row of the chat: what the agent asked and what
// the person decided. Both read the same, a card left without an answer too.
import type { ChatBlock, ChatRow } from './chat-row.js'
import type { ToolResult } from './tool-results.js'
import { askedBy, askedQuestions, type Asked, type AskedQuestion } from '../session/asked-calls.js'

export interface AskedRow {
  kind: Asked['kind']
  title: string
  questions: readonly AskedQuestion[]
  /** The whole plan; '' for a question and for a CLI that leaves the plan out. */
  plan: string
  /** What came of it; undefined while it waits, and when the answer is a later message. */
  outcome?: { text: string; failed: boolean }
}

/** The one question or plan of a group that holds nothing else. */
export function askedCall(entries: readonly ChatRow[]): ChatBlock | undefined {
  const calls = entries.flatMap(row => row.type === 'assistant' && Array.isArray(row.message?.content)
    ? (row.message.content as ChatBlock[]).filter(block => block.type === 'tool_use') : [])
  return calls.length === 1 && askedBy(calls[0]!) ? calls[0] : undefined
}

function resultText(content: ToolResult['content']): string {
  return (typeof content === 'string' ? content : content.map(block => block.text ?? '').join('\n')).trim()
}

const APPROVED = /^(?:the )?user (?:has )?approved /i
const NOT_APPROVED = [
  /^The user did not approve the plan(?: and replied: ([\s\S]*?)(?:\nRemain in plan mode[^\n]*)?$)?/,
  /^The user doesn't want to proceed with this tool use\.(?:[\s\S]*?the user said:\s*([\s\S]*))?/,
  /^The agent proposed a plan that was rejected by the user\./,
]

/** A plan's result is written for the model and can repeat the plan. */
function decision(text: string): string {
  if (APPROVED.test(text)) return 'Approved'
  const refused = NOT_APPROVED.map(form => form.exec(text)).find(Boolean)
  if (refused) return refused[1] ? `Not approved: ${refused[1].trim()}` : 'Not approved'
  return text.split('\n', 1)[0]!
}

/** The first line of a plan without its Markdown marks. */
function planTitle(plan: string): string {
  const line = plan.split('\n').map(one => one.replace(/^[#>*\-\s]+/, '').replace(/[*_`]+/g, '').trim()).find(Boolean)
  if (!line) return 'Plan'
  return /^plan\b/i.test(line) ? line : `Plan: ${line}`
}

export function askedRow(block: ChatBlock, result?: ToolResult): AskedRow {
  const kind = askedBy(block)?.kind ?? 'question'
  const questions = kind === 'question' ? askedQuestions(block.input) : []
  const given = (block.input as { plan?: unknown } | undefined)?.plan
  const plan = kind === 'plan' && typeof given === 'string' ? given.trim() : ''
  const title = kind === 'plan' ? planTitle(plan)
    : questions.map(item => item.question).filter(item => typeof item === 'string' && item.trim()).join(' · ') || 'Question'
  const row = { kind, title, questions, plan }
  if (!result || result.answeredLater) return row
  const text = resultText(result.content)
  const said = kind === 'plan' ? decision(text) : text.replace(/^The user answered:\s*/, '')
  return { ...row, outcome: { text: said || 'No answer', failed: result.isError } }
}
