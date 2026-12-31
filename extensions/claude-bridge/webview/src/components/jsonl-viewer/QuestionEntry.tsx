import { Button } from '../ui/Button'
import type { JSX } from 'preact'
import { askedRow, type ToolResultMap } from '@kamin/bridge-client/chat-view'
import type { ContentBlock } from '../../types/jsonl'
import { AskUserQuestionRender } from './tool-renderers/AskUserQuestionRender'
import { JsonlTextBlock } from './JsonlTextBlock'
import { JsonlTimestamp } from './JsonlTimestamp'
import { useStepExpansion } from './step-expansion'
import styles from './QuestionEntry.module.css'

/** A question or a plan of the model and the person's answer, as one row of the
 *  chat; it opens to the choices that were offered, or to the plan. */
export function QuestionEntry({ block, rowKey, timestamp, toolResults }: {
  block: ContentBlock
  rowKey: string
  timestamp?: string
  toolResults?: ToolResultMap
}): JSX.Element {
  const [open, setOpen] = useStepExpansion(rowKey)
  const { kind, title, questions, plan, outcome } = askedRow(block, block.id ? toolResults?.get(block.id) : undefined)
  return (
    <div class={`jsonl-entry jsonl-entry-assistant ${styles.row}`}>
      <Button size="bare" class={styles.head} aria-expanded={open} onClick={() => setOpen(!open)}>
        <i class={`fas ${kind === 'plan' ? 'fa-clipboard-check' : 'fa-circle-question'} ${styles.mark}`} aria-hidden="true" />
        <span class={styles.text}>
          <span class={styles.question}>{title}</span>
          {outcome && <span class={outcome.failed ? styles.unanswered : styles.answer}>{outcome.text}</span>}
        </span>
        {timestamp && <JsonlTimestamp timestamp={timestamp} />}
        <i class={`fas fa-chevron-right ${styles.arrow}`} aria-hidden="true" />
      </Button>
      {open && <div class={styles.body}>{kind === 'plan' ? <JsonlTextBlock text={plan || 'The CLI did not record the text of this plan.'} />
        : <AskUserQuestionRender input={{ questions: questions.length === 1 ? [{ ...questions[0], question: undefined }] : questions }} />}</div>}
    </div>
  )
}
