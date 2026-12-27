// UI tools — AskUserQuestion, PlanMode, Skill
// These show interactive widgets in the KaminIDE webview.

import type { BrowserWindow } from '@kaminide/host-compat'
import type { McpResult, ToolContext } from '../tool-registry'
import { errorResult, textResult } from '../tool-result'
import { askInTab, closeQuestionCards, openQuestionCards, planWaits, type QuestionChats } from './question-cards'
import { PLAN_APPROVED, PLAN_REJECTED, approvedPlanMessage, rejectedPlanMessage } from '@kamin/bridge-contracts/plan-approval'
import { planAnswerMessage, questionAnswerMessage } from '@kamin/bridge-client/transcript'
import type { AskUserQuestionCard, AskUserQuestionItem } from '@kamin/bridge-contracts/api-prompts'

let mainWindow: BrowserWindow | null = null
let activeTab: (() => string | null) | undefined
type PlanApprover = (tabId: string) => (() => boolean) | undefined
let captureApproval: PlanApprover | undefined
let enterPlan: ((tabId: string) => boolean) | undefined

type PlanConnection = Pick<import('../../ws/kaminide-tab').ConnectionManager,
  'getPermissionSelection' | 'getConversationId' | 'getSessionId' | 'finishPlanMode'>

export function planApprovalFor(current: () => PlanConnection | undefined) {
  const connection = current()
  const before = connection?.getPermissionSelection()?.beforePlan
  if (!connection || !before) return
  const session = connection.getSessionId()
  const chat = connection.getConversationId()
  return () => {
    if (current() !== connection || connection.getSessionId() !== session || connection.getConversationId() !== chat ||
        connection.getPermissionSelection()?.beforePlan !== before) return false
    connection.finishPlanMode()
    return true
  }
}

export function setupUiTools(
  win: BrowserWindow,
  getActiveTabId: () => string | null,
  planApprover?: PlanApprover,
  planEnterer?: (tabId: string) => boolean,
  chats?: QuestionChats,
): void {
  if (mainWindow) disposeUiTools(mainWindow)
  mainWindow = win
  activeTab = getActiveTabId
  captureApproval = planApprover
  enterPlan = planEnterer

  openQuestionCards(win, chats)
}

export function disposeUiTools(win: BrowserWindow): void {
  if (mainWindow !== win) return
  closeQuestionCards()
  mainWindow = null
  activeTab = captureApproval = enterPlan = undefined
}

function sourceTab(context?: ToolContext) {
  return context ? context.tabId : activeTab?.()
}

type Question = AskUserQuestionItem

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

// Some CLI calls encode the entire list as JSON. Validate every item before
// publishing anything because an interactive tool has no automatic timeout.
function normalizeQuestions(input: Record<string, unknown>): Question[] | null {
  let raw = input.questions
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw) } catch { raw = undefined }
  }
  const items = Array.isArray(raw) && raw.length
    ? raw
    : [{ ...input, question: nonEmpty(input.question) ? input.question : input.message }]
  const questions: Question[] = []
  for (const item of items) {
    if (!nonEmpty(item?.question)) return null
    if (item.header != null && typeof item.header !== 'string') return null
    if (item.options != null && !Array.isArray(item.options)) return null
    const options: string[] = []
    for (const option of item.options ?? []) {
      if (nonEmpty(option)) options.push(option)
      else if (nonEmpty(option?.label)) {
        if (option.description != null && typeof option.description !== 'string') return null
        options.push(option.description ? option.label + ' — ' + option.description : option.label)
      } else return null
    }
    questions.push({
      header: item.header ?? undefined, question: item.question,
      options: options.length ? options : undefined, multiSelect: item.multiSelect === true,
    })
  }
  return questions
}

const STOPPED = 'The question was withdrawn before the user answered it.'

/** The answer to a question whose call ended. */
function questionMessage(questions: readonly Question[], answer: string): string | null {
  return answer ? questionAnswerMessage(questions.map(q => q.question), answer) : null
}

/** Shows again a card that was open when the last tab of its chat closed. */
export function reopenQuestion(tabId: string, { requestId, ...card }: AskUserQuestionCard & { requestId: string }): void {
  const message = (answer: string) => card.isPlanApproval ? planMessage(tabId, card.plan ?? '', answer)
    : questionMessage(card.questions ?? [{ question: card.question }], answer)
  void askInTab(tabId, card, { signal: undefined, message }, requestId)
}

export async function askUserQuestion(input: Record<string, unknown>, context?: ToolContext): Promise<McpResult> {
  if (context?.signal?.aborted) return errorResult(STOPPED)
  const questionsList = normalizeQuestions(input)
  if (!questionsList) return errorResult('AskUserQuestion requires questions with non-empty question text and valid option labels.')
  const targetTabId = sourceTab(context)
  // Without a window, or without a tab whose chat would receive the answer, a
  // card could never deliver it: ask in the terminal instead.
  if (!mainWindow || mainWindow.isDestroyed() || !targetTabId) {
    const flattened = questionsList.map(q =>
      `${q.header ? q.header + '\n' : ''}${q.question}${q.options ? '\n' + q.options.join(', ') : ''}`
    ).join('\n\n')
    return textResult(`${flattened}\n\n(No UI window available — answer via terminal)`)
  }

  const first = questionsList[0]!
  // Older views display only the first question.
  const answer = await askInTab(targetTabId, {
    question: first.header ? first.header + '\n\n' + first.question : first.question,
    options: first.options,
    questions: questionsList,
  }, { signal: context?.signal, message: (answer) => questionMessage(questionsList, answer) })
  if (answer === null) return errorResult(STOPPED)
  if (!answer) return textResult('The user dismissed the question without answering.')
  return textResult(`The user answered: ${answer}`)
}

/** Switches the calling chat to plan mode (read-only until the plan is
 * approved). Success is reported only when the switch happened. */
export async function enterPlanMode(_input: Record<string, unknown>, context?: ToolContext): Promise<McpResult> {
  if (context?.signal?.aborted) return errorResult(STOPPED)
  const tabId = sourceTab(context)
  if (!tabId) return errorResult('Plan mode is not available: this call is not tied to a chat.')
  if (!enterPlan?.(tabId)) return errorResult('Plan mode could not be entered for this chat.')
  return textResult('Entered plan mode. Changes will be planned but not executed until approved.')
}

/** The decision about a plan whose call ended. It is about the chat as it is now. */
function planMessage(tabId: string, plan: string, answer: string) {
  if (!answer) return null
  if (answer === PLAN_REJECTED) return rejectedPlanMessage(plan)
  if (answer !== PLAN_APPROVED) return planAnswerMessage(plan, `I do not approve it yet: ${answer}`)
  const approve = captureApproval?.(tabId)
  return { text: approvedPlanMessage(plan, !!approve), accepted: () => { approve?.() } }
}

export async function exitPlanMode(input: Record<string, unknown>, context?: ToolContext): Promise<McpResult> {
  if (context?.signal?.aborted) return errorResult(STOPPED)
  const owner = mainWindow
  const plan = input.plan
  if (!nonEmpty(plan)) return errorResult('A nonempty plan is required.')
  const targetTabId = sourceTab(context)

  if (!owner || owner.isDestroyed() || !targetTabId) {
    return textResult(`Plan submitted:\n${plan.slice(0, 500)}\n\n(No UI window available — approve via terminal)`)
  }

  if (planWaits(targetTabId)) return errorResult('Another plan is awaiting approval.')
  const approve = captureApproval?.(targetTabId)
  if (captureApproval && !approve) return errorResult('Enter plan mode before requesting approval.')
  const answer = await askInTab(targetTabId, {
    question: 'Approve this plan?',
    options: [PLAN_APPROVED, PLAN_REJECTED, 'Edit'],
    plan,
    isPlanApproval: true,
  }, { signal: context?.signal, message: (answer) => planMessage(targetTabId, plan, answer) })
  if (answer === null || context?.signal?.aborted || owner !== mainWindow || owner.isDestroyed()) return errorResult(STOPPED)
  if (answer === PLAN_APPROVED) {
    if (!approve?.()) return errorResult('The current chat or plan changed. Request approval again.')
    return textResult('The user approved the plan. Check the current permission mode before execution.')
  }
  if (answer === PLAN_REJECTED || !answer) return textResult('The user did not approve the plan. Remain in plan mode; writing is prohibited.')
  return textResult(`The user did not approve the plan and replied: ${answer}\nRemain in plan mode and revise the plan.`)
}
