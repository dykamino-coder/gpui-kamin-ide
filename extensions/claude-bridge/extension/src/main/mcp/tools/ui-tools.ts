// UI tools — AskUserQuestion, PlanMode, Skill
// These show interactive widgets in the KaminIDE webview.

import type { BrowserWindow, IpcMainEvent } from '@kaminide/host-compat'
import { ipcMain } from '@kaminide/host-compat'
import type { McpResult } from '../tool-registry'
import { errorResult, textResult } from '../tool-result'
import { randomUUID } from 'crypto'
import { PLAN_APPROVED, PLAN_REJECTED } from '../../../../../webview/shared/plan-approval'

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
  question: string
  isPlanApproval: boolean
  /** Ends the waiting tool call with the user's answer; `null`: withdrawn. */
  settle: (answer: string | null) => void
}
const pendingQuestions = new Map<string, PendingQuestion>()

let mainWindow: BrowserWindow | null = null
let activeTabId: string | null = null
let approvePlan: ((tabId: string) => void) | undefined
let enterPlan: ((tabId: string) => boolean) | undefined

export function setupUiTools(
  win: BrowserWindow,
  _getActiveTabId: () => string | null,
  planApprover?: (tabId: string) => void,
  planEnterer?: (tabId: string) => boolean,
): void {
  mainWindow = win
  activeTabId = null
  approvePlan = planApprover
  enterPlan = planEnterer

  ipcMain.on('ask-user-response', (_event: IpcMainEvent, requestId: string, answer: string, tabId?: string) => {
    const pending = pendingQuestions.get(requestId)
    // A card names its tab; an answer from another tab's card is not this one.
    if (pending && typeof tabId === 'string' && pending.tabId !== tabId) return
    // Unknown (answered already, stopped, cancelled with its tab): only settle
    // the card. A late or repeated answer never becomes a message of its own.
    if (!pending) return publishResolved(typeof tabId === 'string' ? tabId : null, requestId)
    pendingQuestions.delete(requestId)
    publishResolved(pending.tabId, requestId)
    pending.settle(typeof answer === 'string' ? answer.trim() : '')
  })
}

/** The receipt a question card waits for: the question left this host
 *  (answered, cancelled, or no longer known). */
function publishResolved(tabId: string | null, requestId: string): void {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('ask-user-resolved', tabId, { requestId })
  } catch {
    // A detached view drops the card with the closed tab or on its next sync.
  }
}

/** A closed tab has no one to answer its questions: drop them, with receipts. */
export function cancelTabQuestions(tabId: string): void {
  for (const [requestId, pending] of pendingQuestions) {
    if (pending.tabId !== tabId) continue
    pendingQuestions.delete(requestId)
    publishResolved(tabId, requestId)
    pending.settle(null)
  }
}

export function updateUiToolsWindow(win: BrowserWindow): void {
  mainWindow = win
}

export function updateUiToolsActiveTab(tabId: string | null): void {
  activeTabId = tabId
}

type QuestionContext = { tabId?: string | null; signal?: AbortSignal }

/** Shows the card in the asking tab and waits for its answer. `null` when the
 *  call was stopped first: the card is withdrawn and no answer is taken. */
function askInTab(
  tabId: string,
  card: Record<string, unknown>,
  question: string,
  isPlanApproval: boolean,
  signal: AbortSignal | undefined,
): Promise<string | null> {
  if (signal?.aborted) return Promise.resolve(null)
  const requestId = randomUUID()
  return new Promise<string | null>((resolve) => {
    const stop = (): void => {
      if (pendingQuestions.get(requestId) !== entry) return
      pendingQuestions.delete(requestId)
      publishResolved(tabId, requestId)
      resolve(null)
    }
    const entry: PendingQuestion = {
      tabId,
      question,
      isPlanApproval,
      settle: (answer) => {
        signal?.removeEventListener('abort', stop)
        resolve(answer)
      },
    }
    // Register first: publication can synchronously answer.
    pendingQuestions.set(requestId, entry)
    signal?.addEventListener('abort', stop, { once: true })
    mainWindow!.webContents.send('ask-user-question', tabId, { requestId, ...card })
  })
}

const STOPPED = 'The question was withdrawn before the user answered it.'

export async function askUserQuestion(input: Record<string, unknown>, context?: QuestionContext): Promise<McpResult> {
  // Normalize both formats into a `questions[]` array of {header, question, options[]}.
  type RawQuestion = {
    question: string
    header?: string
    options?: Array<{ label: string; description?: string; preview?: string }>
    multiSelect?: boolean
  }
  // CLI шлёт questions то массивом, то JSON-СТРОКОЙ (наблюдалось живьём:
  // `"questions": "[{\"question\"..."`). Без парса строка проваливалась в
  // legacy-ветку с ПУСТЫМ вопросом — виджет рисовал голый textarea без опций.
  let rawQuestions = input.questions as RawQuestion[] | string | undefined
  if (typeof rawQuestions === 'string') {
    try { rawQuestions = JSON.parse(rawQuestions) as RawQuestion[] } catch { rawQuestions = undefined }
  }

  type SimpleQuestion = { header?: string; question: string; options?: string[]; multiSelect?: boolean }
  let questionsList: SimpleQuestion[] = []

  if (rawQuestions && Array.isArray(rawQuestions) && rawQuestions.length > 0) {
    questionsList = rawQuestions.map(q => ({
      header: q.header,
      question: q.question,
      options: q.options?.map(opt => opt.description ? `${opt.label} — ${opt.description}` : opt.label),
      multiSelect: q.multiSelect === true,
    }))
  } else {
    const legacyQuestion = (input.question as string) || (input.message as string) || ''
    const legacyOptions = input.options as string[] | undefined
    questionsList = [{ question: legacyQuestion, options: legacyOptions }]
  }

  const targetTabId = context?.tabId ?? activeTabId
  // Without a window, or without a tab whose chat would receive the answer, a
  // card could never deliver it: ask in the terminal instead.
  if (!mainWindow || mainWindow.isDestroyed() || !targetTabId) {
    const flattened = questionsList.map(q =>
      `${q.header ? q.header + '\n' : ''}${q.question}${q.options ? '\n' + q.options.join(', ') : ''}`
    ).join('\n\n')
    return {
      content: [{ type: 'text', text: `${flattened}\n\n(No UI window available — answer via terminal)` }],
    }
  }

  const firstQuestion = questionsList[0]?.question ?? ''
  // Back-compat payload:
  //   `question`/`options` hold the first question (old widgets fall back to this)
  //   `questions` carries the full list so the new widget can render tabs.
  const answer = await askInTab(targetTabId, {
    question: questionsList[0]?.header ? `${questionsList[0]!.header}\n\n${questionsList[0]!.question}` : firstQuestion,
    options: questionsList[0]?.options,
    questions: questionsList,
  }, firstQuestion, false, context?.signal)
  if (answer === null) return errorResult(STOPPED)
  if (!answer) return textResult('The user dismissed the question without answering.')
  return textResult(`The user answered: ${answer}`)
}

/** Switches the calling chat to plan mode (read-only until the plan is
 * approved). Success is reported only when the switch happened. */
export async function enterPlanMode(_input: Record<string, unknown>, context?: { tabId?: string | null }): Promise<McpResult> {
  const tabId = context?.tabId ?? activeTabId
  if (!tabId) return errorResult('Plan mode is not available: this call is not tied to a chat.')
  if (!enterPlan?.(tabId)) return errorResult('Plan mode could not be entered for this chat.')
  return textResult('Entered plan mode. Changes will be planned but not executed until approved.')
}

export async function exitPlanMode(input: Record<string, unknown>, context?: QuestionContext): Promise<McpResult> {
  const plan = (input.plan as string) || ''
  const targetTabId = context?.tabId ?? activeTabId

  if (!mainWindow || mainWindow.isDestroyed() || !targetTabId) {
    return {
      content: [{
        type: 'text',
        text: `Plan submitted:\n${plan.slice(0, 500)}\n\n(No UI window available — approve via terminal)`,
      }],
    }
  }

  const answer = await askInTab(targetTabId, {
    question: 'Approve this plan?',
    options: [PLAN_APPROVED, PLAN_REJECTED, 'Edit'],
    plan,
    isPlanApproval: true,
  }, 'Approve plan', true, context?.signal)
  if (answer === null) return errorResult(STOPPED)
  if (answer === PLAN_APPROVED) {
    approvePlan?.(targetTabId)
    return textResult('The user approved the plan. You may execute it.')
  }
  if (answer === PLAN_REJECTED || !answer) return textResult('The user did not approve the plan. Remain in plan mode; writing is prohibited.')
  return textResult(`The user did not approve the plan and replied: ${answer}\nRemain in plan mode and revise the plan.`)
}
