// UI tools — AskUserQuestion, PlanMode, Skill
// These show interactive widgets in the KaminIDE webview.

import type { BrowserWindow, IpcMainEvent } from '@kaminide/host-compat'
import { ipcMain } from '@kaminide/host-compat'
import type { McpResult, ToolContext } from '../tool-registry'
import { errorResult, textResult } from '../tool-result'
import { randomUUID } from 'crypto'
import { PLAN_APPROVED, PLAN_REJECTED } from '@kamin/bridge-contracts/plan-approval'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import type { AskUserQuestionCard, AskUserQuestionItem } from '@kamin/bridge-contracts/api-prompts'

// ─── Pending question bookkeeping ───────────────────────
// A question is the tool call itself: the call stays open until its card is
// answered, and the answer is the call's result, keyed by the card's request
// id. Every engine reaches these tools through the same Bridge MCP call, whose
// deadline is unbounded for interactive tools (server `interactive-tools.ts`),
// so the answer can never arrive as a free-standing user message, in another
// chat, or after the question ended.
type PendingQuestion = {
  /** The asking tab: its answer can reach no other chat. */
  tabId: string
  plan: boolean
  /** Ends the waiting tool call with the user's answer; `null`: withdrawn. */
  settle: (answer: string | null) => void
}
const pendingQuestions = new Map<string, PendingQuestion>()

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
): void {
  if (mainWindow) disposeUiTools(mainWindow)
  mainWindow = win
  activeTab = getActiveTabId
  captureApproval = planApprover
  enterPlan = planEnterer

  ipcMain.on('ask-user-response', receiveAnswer)
}

export function disposeUiTools(win: BrowserWindow): void {
  if (mainWindow !== win) return
  ipcMain.off('ask-user-response', receiveAnswer)
  for (const pending of [...pendingQuestions.values()]) pending.settle(null)
  mainWindow = null
  activeTab = captureApproval = enterPlan = undefined
}

function receiveAnswer(_event: IpcMainEvent, requestId: string, answer: string, tabId?: string): void {
  const pending = pendingQuestions.get(requestId)
  if (!pending) return publishResolved(typeof tabId === 'string' ? tabId : null, requestId)
  if (typeof tabId === 'string' && pending.tabId !== tabId) return
  pending.settle(typeof answer === 'string' ? answer.trim() : '')
}

/** The receipt a question card waits for: the question left this host
 *  (answered, cancelled, or no longer known). */
function publishResolved(tabId: string | null, requestId: string): void {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) emitPageEvent(mainWindow.webContents, 'ask-user-resolved', tabId, { requestId })
  } catch {
    // A detached view drops the card with the closed tab or on its next sync.
  }
}

/** A closed tab has no one to answer its questions: drop them, with receipts. */
export function cancelTabQuestions(tabId: string): void {
  for (const pending of pendingQuestions.values()) {
    if (pending.tabId === tabId) pending.settle(null)
  }
}

function sourceTab(context?: ToolContext) {
  return context ? context.tabId : activeTab?.()
}

/** Shows the card in the asking tab and waits for its answer. `null` when the
 *  call was stopped first: the card is withdrawn and no answer is taken. */
function askInTab(
  tabId: string,
  card: AskUserQuestionCard,
  signal: AbortSignal | undefined,
): Promise<string | null> {
  if (signal?.aborted) return Promise.resolve(null)
  const requestId = randomUUID()
  return new Promise<string | null>((resolve, reject) => {
    const stop = () => entry.settle(null)
    const entry: PendingQuestion = {
      tabId,
      plan: card.isPlanApproval === true,
      settle: (answer) => {
        if (pendingQuestions.get(requestId) !== entry) return
        pendingQuestions.delete(requestId)
        signal?.removeEventListener('abort', stop)
        publishResolved(tabId, requestId)
        resolve(answer)
      },
    }
    // Register first: publication can synchronously answer.
    pendingQuestions.set(requestId, entry)
    signal?.addEventListener('abort', stop, { once: true })
    try {
      emitPageEvent(mainWindow!.webContents, 'ask-user-question', tabId, { requestId, ...card, askedAt: Date.now() })
    } catch (error) {
      reject(error)
      stop()
    }
  })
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
  }, context?.signal)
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

export async function exitPlanMode(input: Record<string, unknown>, context?: ToolContext): Promise<McpResult> {
  if (context?.signal?.aborted) return errorResult(STOPPED)
  const owner = mainWindow
  const plan = input.plan
  if (!nonEmpty(plan)) return errorResult('A nonempty plan is required.')
  const targetTabId = sourceTab(context)

  if (!owner || owner.isDestroyed() || !targetTabId) {
    return textResult(`Plan submitted:\n${plan.slice(0, 500)}\n\n(No UI window available — approve via terminal)`)
  }

  for (const pending of pendingQuestions.values()) {
    if (pending.plan && pending.tabId === targetTabId) return errorResult('Another plan is awaiting approval.')
  }
  const approve = captureApproval?.(targetTabId)
  if (captureApproval && !approve) return errorResult('Enter plan mode before requesting approval.')
  const answer = await askInTab(targetTabId, {
    question: 'Approve this plan?',
    options: [PLAN_APPROVED, PLAN_REJECTED, 'Edit'],
    plan,
    isPlanApproval: true,
  }, context?.signal)
  if (answer === null || context?.signal?.aborted || owner !== mainWindow || owner.isDestroyed()) return errorResult(STOPPED)
  if (answer === PLAN_APPROVED) {
    if (!approve?.()) return errorResult('The current chat or plan changed. Request approval again.')
    return textResult('The user approved the plan. Check the current permission mode before execution.')
  }
  if (answer === PLAN_REJECTED || !answer) return textResult('The user did not approve the plan. Remain in plan mode; writing is prohibited.')
  return textResult(`The user did not approve the plan and replied: ${answer}\nRemain in plan mode and revise the plan.`)
}
