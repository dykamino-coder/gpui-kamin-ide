import { Button } from '../ui/Button'
import { questionTitle } from './question-title'
import { choiceDraft } from './question-draft'
import { answerCard } from './answer-card'
import { returnTyped, useQuestionLeave } from '../../lib/question-leave'
import { PLAN_APPROVED, PLAN_REJECTED } from '@kamin/bridge-contracts/plan-approval'
import { useBridge } from '../../hooks/useBridge'
import { WidgetHeader } from './WidgetHeader'
import { WidgetBody } from './WidgetBody'
import { WidgetActions } from './WidgetActions'
import { AskUserOptions } from './AskUserOptions'
import { AskUserTextInput } from './AskUserTextInput'
import { PlanText } from './PlanText'
import { SectionTabs } from '../customize/shared/SectionTabs'
import styles from './AskUserWidget.module.css'

interface MultiQuestion {
  header?: string
  question: string
  options?: string[]
  /** true: several options can be chosen (checkboxes, not radio buttons). */
  multiSelect?: boolean
}

interface AskUserWidgetProps {
  card?: object
  tabId: string
  data: {
    requestId: string
    question: string
    options?: string[]
    plan?: string
    isPlanApproval?: boolean
    questions?: MultiQuestion[]
  }
  answered?: boolean
}

export function AskUserWidget({ tabId, data, answered, card }: AskUserWidgetProps) {
  const bridge = useBridge()
  // Multi-question: array of {selectedIndex, text} per question; otherwise
  // single-question path uses items[0].
  const items: MultiQuestion[] = (data.questions && data.questions.length > 0)
    ? data.questions
    : [{ question: data.question, options: data.options }]
  const { activeTab, answers } = choiceDraft(card ?? data, items.length)

  const isPlan = !!data.isPlanApproval
  const isMulti = items.length > 1

  const icon = isPlan ? 'fas fa-clipboard-list' : 'fas fa-circle-question'
  const title = questionTitle(tabId, isPlan)
  // The title says plan or question; only a count of several adds something.
  const count = items[activeTab.value]?.options?.length ?? 0
  const typeBadge = !isPlan && isMulti ? `${items.length} questions` : !isPlan && count > 1 ? count + ' choices' : undefined

  // Sent once; the card stays, disabled, until the host confirms the answer
  // reached its tab (ask-user-resolved).
  function respond(answer: string) {
    if (answered) return
    answerCard(tabId, 'askUser', data.requestId, () =>
      bridge.respondAskUser(data.requestId, answer, tabId))
  }

  const leaving = useQuestionLeave(() => {
    returnTyped(tabId, 'askUser', data.requestId)
    respond('')
  })

  function updateAnswer(idx: number, patch: { selected?: number | null; picked?: number[]; text?: string }) {
    const next = answers.value.slice()
    next[idx] = { ...next[idx]!, ...patch }
    answers.value = next
  }

  function togglePicked(idx: number, opt: number) {
    const cur = answers.value[idx]!.picked
    updateAnswer(idx, { picked: cur.includes(opt) ? cur.filter(o => o !== opt) : [...cur, opt] })
  }

  function pickedAnswer(q: MultiQuestion, a: { picked: number[] }): string {
    return a.picked.slice().sort((x, y) => x - y).map(o => q.options![o]!).join('; ')
  }

  function collectAnswer(): string | null {
    const parts: string[] = []
    for (let i = 0; i < items.length; i++) {
      const q = items[i]!
      const a = answers.value[i]!
      let ans = a.text.trim()
      if (!ans && q.options) {
        if (q.multiSelect && a.picked.length > 0) ans = pickedAnswer(q, a)
        else if (!q.multiSelect && a.selected !== null) ans = q.options[a.selected]!
      }
      if (!ans) return null  // a question is unanswered
      const label = q.header || q.question.split('\n')[0]!.slice(0, 60)
      parts.push(isMulti ? `${label}: ${ans}` : ans)
    }
    return parts.join('\n')
  }

  function handleSubmit() {
    const answer = collectAnswer()
    if (!answer) return
    respond(answer)
  }

  function handleSkip() {
    respond('[Skipped by user]')
  }

  const current = items[activeTab.value]!
  const currentAnswer = answers.value[activeTab.value]!
  const feedback = isPlan ? currentAnswer.text.trim() : ''
  const optionDone = (q: MultiQuestion, a: { selected: number | null; picked: number[] }) =>
    !!q.options && (q.multiSelect ? a.picked.length > 0 : a.selected !== null)
  const allAnswered = items.every((q, i) => {
    const a = answers.value[i]!
    return !!a.text.trim() || optionDone(q, a)
  })

  return (
    <div class={styles.card} {...leaving}>
      <WidgetHeader icon={icon} title={title} typeBadge={typeBadge} />
      <WidgetBody>
        {isMulti && (
          <div class={styles.questions}>
            <SectionTabs label="Questions" active={String(activeTab.value)} onSelect={(id) => { activeTab.value = Number(id) }}
              tabs={items.map((q, i) => {
                const a = answers.value[i]!
                const done = !!a.text.trim() || optionDone(q, a)
                return { id: String(i), label: q.header || `Q${i + 1}`, icon: done ? 'fa-check' : undefined }
              })}
            />
          </div>
        )}

        <div class="widget-message" style="white-space:pre-wrap">
          {current.header && isMulti ? current.question : (current.header ? `${current.header}\n\n${current.question}` : current.question)}
        </div>

        {data.plan && <PlanText plan={data.plan} />}

        {!isPlan && current.options && current.options.length > 0 && (
          <AskUserOptions
            key={`opts-${activeTab.value}`}
            options={current.options}
            requestId={`${data.requestId}-${activeTab.value}`}
            selectedIndex={currentAnswer.selected}
            multiSelect={current.multiSelect === true}
            pickedIndexes={currentAnswer.picked}
            onChange={idx => {
              if (current.multiSelect) togglePicked(activeTab.value, idx)
              else updateAnswer(activeTab.value, { selected: idx })
            }}
          />
        )}

        <AskUserTextInput
          key={`text-${activeTab.value}`}
          placeholder={isPlan ? 'Describe changes to the plan...' : current.options && current.options.length > 0 ? 'Or type a custom answer...' : 'Type your answer...'}
          value={currentAnswer.text}
          onChange={val => updateAnswer(activeTab.value, { text: val })}
        />
      </WidgetBody>
      <WidgetActions>
        {isPlan ? (
          <>
            {feedback ? (
              <Button class="widget-btn" onClick={() => respond('Requested changes: ' + feedback)} disabled={answered}>Request changes</Button>
            ) : (
              <>
                <Button variant="primary" class="widget-btn accept" onClick={() => respond(PLAN_APPROVED)} disabled={answered}>Approve</Button>
                <Button variant="danger" class="widget-btn deny" onClick={() => respond(PLAN_REJECTED)} disabled={answered}>Reject</Button>
              </>
            )}
          </>
        ) : (
          <>
            {isMulti && activeTab.value < items.length - 1 && (
              <Button class="widget-btn" onClick={() => { activeTab.value = Math.min(items.length - 1, activeTab.value + 1) }}>
                Next →
              </Button>
            )}
            <Button variant="primary" class="widget-btn accept" onClick={handleSubmit} disabled={!allAnswered || answered}>
              Submit{isMulti ? ` (${items.filter((q, i) => { const a = answers.value[i]!; return !!a.text.trim() || optionDone(q, a) }).length}/${items.length})` : ''}
            </Button>
            <Button class="widget-btn dismiss" onClick={handleSkip} disabled={answered}>Skip</Button>
          </>
        )}
      </WidgetActions>
    </div>
  )
}
