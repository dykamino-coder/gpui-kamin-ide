// The questions and plans of a chat whose call ended before the person decided.
// Their answer came later as a message, so the row of the call shows no failure.
import type { ChatBlock, ChatRow } from './chat-row.js'
import type { ToolResult, ToolResultMap } from './tool-results.js'
import { askedBy, type Asked } from '../session/asked-calls.js'
import { lateAnswerKind } from '../session/late-answer.js'

export { askedQuestions, type AskedQuestion } from '../session/asked-calls.js'

const UNANSWERED = 'Not answered before the chat stopped.'

/** `text`: what the call asks, or the whole message of the answer. */
interface Step extends Asked {
  /** Of a call; an answer has none. */
  id?: string
}

export class AskedQuestions {
  /** The calls and the answers, as they stand in the chat. */
  private readonly steps: Step[] = []
  /** What a result was, and what is shown for it. */
  private readonly changed = new Map<string, { recorded: ToolResult; shown: ToolResult }>()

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
    for (const step of later.steps) this.steps.push(step)
    for (const [id, change] of later.changed) this.changed.set(id, change)
  }

  /** `replace` gets what the result of each such call is by now, when it changed. */
  settle(results: ToolResultMap, replace: (id: string, result: ToolResult) => void): void {
    const { open, answered } = this.match(id => {
      const result = this.recorded(id, results)
      return !!result && (result.isError || !!result.unfinished)
    })
    const show = (id: string, wanted: (recorded: ToolResult) => ToolResult) => {
      const recorded = this.recorded(id, results)!
      const shown = wanted(recorded)
      const now = results.get(id)!
      if (now.content === shown.content && now.answeredLater === shown.answeredLater) return
      this.changed.set(id, { recorded, shown })
      replace(id, shown)
    }
    for (const id of answered) show(id, () => ({ content: '', isError: false, answeredLater: true }))
    for (const id of open) show(id, recorded => recorded.unfinished ? { ...recorded, content: UNANSWERED } : recorded)
  }

  /** The result as the chat has it, whatever is shown for it. */
  private recorded(id: string, results: ToolResultMap): ToolResult | undefined {
    const now = results.get(id)
    const change = this.changed.get(id)
    return change && change.shown === now ? change.recorded : now
  }

  /** An answer settles one call: the last one before it that asks what it quotes.
   *  A call without a text (older CLIs left the plan out) takes one that quotes no other. */
  private match(failed: (id: string) => boolean): { open: string[]; answered: Set<string> } {
    const open: Step[] = [] // the newest first
    const answered = new Set<string>()
    for (const step of this.steps) {
      if (step.id !== undefined) {
        // A compaction repeats the last calls with their answers.
        const again = open.findIndex(({ id }) => id === step.id)
        if (again >= 0) open.splice(again, 1)
        if (failed(step.id)) open.unshift(step)
        continue
      }
      const quotes = open.findIndex(({ kind, text }) => kind === step.kind && text !== '' && step.text.includes(text))
      const at = quotes >= 0 ? quotes : open.findIndex(({ kind, text }) => kind === step.kind && text === '')
      if (at >= 0) answered.add(open.splice(at, 1)[0]!.id!)
    }
    return { open: open.map(({ id }) => id!).filter(id => !answered.has(id)), answered }
  }

  private readCall(block: ChatBlock): void {
    const call = block.id ? askedBy(block) : undefined
    if (call) this.steps.push({ ...call, id: block.id! })
  }

  private readMessage(text: string): void {
    const kind = lateAnswerKind(text)
    if (kind) this.steps.push({ kind, text })
  }
}
