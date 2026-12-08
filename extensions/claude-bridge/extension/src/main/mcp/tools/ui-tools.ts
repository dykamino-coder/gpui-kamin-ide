// UI tools — AskUserQuestion, PlanMode, Skill
// These show interactive widgets in the KaminIDE webview.

import type { BrowserWindow, IpcMainEvent } from '@kaminide/host-compat'
import { ipcMain } from '@kaminide/host-compat'
import type { McpResult } from '../tool-registry'
import { errorResult, textResult } from '../tool-result'
import { randomUUID } from 'crypto'
import { PLAN_APPROVED, PLAN_REJECTED } from '../../../../../webview/shared/plan-approval'
import { publishQuestionUndelivered } from '../../question-undelivered'

// ─── Pending question bookkeeping ───────────────────────
// We run everything in "deferred" mode: the MCP call returns immediately with
// a placeholder so the CLI's built-in elicitation/tool-timeout clocks never
// fire. The user's real answer is later injected as a normal user turn via
// PTY (that's what the CLI would see if the user just typed it).
type PendingQuestion = {
  /** The asking tab: its answer can reach no other chat. */
  tabId: string
  question: string
  isPlanApproval: boolean
}
const pendingQuestions = new Map<string, PendingQuestion>()

let mainWindow: BrowserWindow | null = null
let activeTabId: string | null = null
/** Types into the tab's session; false when the session could not take it now. */
let sendToPty: ((tabId: string, text: string) => boolean) | null = null
let approvePlan: ((tabId: string) => void) | undefined
let enterPlan: ((tabId: string) => boolean) | undefined

export function setupUiTools(
  win: BrowserWindow,
  _getActiveTabId: () => string | null,
  ptySender?: (tabId: string, text: string) => boolean,
  planApprover?: (tabId: string) => void,
  planEnterer?: (tabId: string) => boolean,
): void {
  mainWindow = win
  activeTabId = null
  approvePlan = planApprover
  enterPlan = planEnterer
  if (ptySender) sendToPty = ptySender

  ipcMain.on('ask-user-response', (_event: IpcMainEvent, requestId: string, answer: string, tabId?: string) => {
    const pending = pendingQuestions.get(requestId)
    // A card names its tab; an answer from another tab's card is not this one.
    if (pending && typeof tabId === 'string' && pending.tabId !== tabId) return
    // Unknown (answered elsewhere, cancelled with its tab): still settle the card.
    if (!pending) return publishResolved(typeof tabId === 'string' ? tabId : null, requestId)

    // The answer goes into the asking tab as if the user typed it. The question
    // is settled only once its chat took the answer; otherwise it stays open
    // and the card is offered again, so an answer is never lost behind a
    // card that looks answered.
    const clean = (answer ?? '').trim()
    const text = clean.length > 0 ? clean : '[User dismissed the question]'
    // Short answers: plain type + CR. Long/multiline: bracketed paste.
    const typed = text.length < 400 && !text.includes('\n') ? text : `\x1b[200~${text}\x1b[201~`
    if (!sendToPty?.(pending.tabId, typed) || !sendToPty(pending.tabId, '\r')) {
      publishQuestionUndelivered(mainWindow, pending.tabId, requestId, 'askUser')
      return
    }
    pendingQuestions.delete(requestId)
    publishResolved(pending.tabId, requestId)
    if (pending.isPlanApproval && clean === PLAN_APPROVED) approvePlan?.(pending.tabId)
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
  }
}

export function updateUiToolsWindow(win: BrowserWindow): void {
  mainWindow = win
}

export function updateUiToolsActiveTab(tabId: string | null): void {
  activeTabId = tabId
}

export function updateUiToolsPtySender(fn: (tabId: string, text: string) => boolean): void {
  sendToPty = fn
}

const DEFERRED_RESULT_TEXT =
  'The user is still answering this question in the UI. Their reply will arrive as the next user message — do not act yet, wait for it.'

export async function askUserQuestion(input: Record<string, unknown>, context?: { tabId?: string | null }): Promise<McpResult> {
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

  const requestId = randomUUID()
  const firstQuestion = questionsList[0]?.question ?? ''

  pendingQuestions.set(requestId, { tabId: targetTabId, question: firstQuestion, isPlanApproval: false })

  // Back-compat payload:
  //   `question`/`options` hold the first question (old widgets fall back to this)
  //   `questions` carries the full list so the new widget can render tabs.
  mainWindow.webContents.send('ask-user-question', targetTabId, {
    requestId,
    question: questionsList[0]?.header ? `${questionsList[0]!.header}\n\n${questionsList[0]!.question}` : firstQuestion,
    options: questionsList[0]?.options,
    questions: questionsList,
  })

  return { content: [{ type: 'text', text: DEFERRED_RESULT_TEXT }] }
}

/** Switches the calling chat to plan mode (read-only until the plan is
 * approved). Success is reported only when the switch happened. */
export async function enterPlanMode(_input: Record<string, unknown>, context?: { tabId?: string | null }): Promise<McpResult> {
  const tabId = context?.tabId ?? activeTabId
  if (!tabId) return errorResult('Plan mode is not available: this call is not tied to a chat.')
  if (!enterPlan?.(tabId)) return errorResult('Plan mode could not be entered for this chat.')
  return textResult('Entered plan mode. Changes will be planned but not executed until approved.')
}

export async function exitPlanMode(input: Record<string, unknown>, context?: { tabId?: string | null }): Promise<McpResult> {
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

  const requestId = randomUUID()

  pendingQuestions.set(requestId, { tabId: targetTabId, question: 'Approve plan', isPlanApproval: true })

  mainWindow.webContents.send('ask-user-question', targetTabId, {
    requestId,
    question: 'Approve this plan?',
    options: [PLAN_APPROVED, PLAN_REJECTED, 'Edit'],
    plan,
    isPlanApproval: true,
  })

  return { content: [{ type: 'text', text: DEFERRED_RESULT_TEXT }] }
}
