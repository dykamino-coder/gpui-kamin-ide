import type { JSX } from 'preact'
import type { ToolResultMap } from '@kamin/bridge-client/chat-view'
import type { ContentBlock, JsonlEntryData } from '../../types/jsonl'
import { stripMcpPrefix } from '../../lib/mcp-tool-name'
import { AskUserQuestionRender } from './tool-renderers/AskUserQuestionRender'
import { JsonlTimestamp } from './JsonlTimestamp'
import { useStepExpansion } from './step-expansion'
import styles from './QuestionEntry.module.css'

/** The question call of a group that holds nothing else. */
export function questionOf(entries: readonly JsonlEntryData[]): ContentBlock | undefined {
  const calls = entries.flatMap(row => row.type === 'assistant' && Array.isArray(row.message?.content)
    ? (row.message.content as ContentBlock[]).filter(block => block.type === 'tool_use') : [])
  return calls.length === 1 && stripMcpPrefix(calls[0]!.name ?? '') === 'AskUserQuestion' ? calls[0] : undefined
}

interface Question { question?: unknown }

function questionsOf(input: unknown): Question[] {
  let questions = (input as { questions?: unknown } | undefined)?.questions
  // Some CLI calls encode the entire list as JSON.
  if (typeof questions === 'string') try { questions = JSON.parse(questions) } catch { questions = undefined }
  return (Array.isArray(questions) ? questions as Question[] : [input as Question]).filter(Boolean)
}
function answerText(content: string | ContentBlock[] | undefined): string {
  const text = typeof content === 'string' ? content : (content ?? []).map(block => block.text ?? '').join('\n')
  return text.replace(/^The user answered:\s*/, '').trim()
}

/** A question the model asked and the person's answer, as one row of the chat;
 *  it opens to the choices that were offered. */
export function QuestionEntry({ block, rowKey, timestamp, toolResults }: {
  block: ContentBlock
  rowKey: string
  timestamp?: string
  toolResults?: ToolResultMap
}): JSX.Element {
  const [open, setOpen] = useStepExpansion(rowKey)
  const result = block.id ? toolResults?.get(block.id) : undefined
  const answer = answerText(result?.content)
  const questions = questionsOf(block.input)
  const text = questions.map(item => item.question).filter(item => typeof item === 'string' && item.trim()).join(' · ')
  return (
    <div class={`jsonl-entry jsonl-entry-assistant ${styles.row}`}>
      <button type="button" class={styles.head} aria-expanded={open} onClick={() => setOpen(!open)}>
        <i class={`fas fa-circle-question ${styles.mark}`} aria-hidden="true" />
        <span class={styles.text}>
          <span class={styles.question}>{text || 'Question'}</span>
          {result && <span class={result.isError ? styles.unanswered : styles.answer}>{answer || 'No answer'}</span>}
        </span>
        {timestamp && <JsonlTimestamp timestamp={timestamp} />}
        <i class={`fas fa-chevron-right ${styles.arrow}`} aria-hidden="true" />
      </button>
      {open && <div class={styles.body}><AskUserQuestionRender input={{ questions: questions.length === 1 ? [{ ...questions[0], question: undefined }] : questions }} /></div>}
    </div>
  )
}
