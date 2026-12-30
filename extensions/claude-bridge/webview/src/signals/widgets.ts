import { computed, signal } from '@preact/signals'
import type { AskUserQuestionCard, StandingQuestion } from '@kamin/bridge-contracts/api-prompts'
import type { ElicitationRequest, KaminBridgeApi, PermissionRequest } from '@kamin/bridge-contracts/types'
import { keptOnItsWay, keptSettled } from '../lib/kept-answers'
import { clearStreamRetry } from './stream-retry'

export type WidgetType = 'elicitation' | 'permission' | 'askUser' | 'mcpElicitation'

export const QUESTION_KINDS: Record<string, WidgetType> = {
  'permission-request': 'permission', 'elicitation-request': 'elicitation',
  'ask-user-question': 'askUser', 'mcp-elicitation-request': 'mcpElicitation',
}

/** What each kind of card shows. All but the last always name the chat they belong to. */
interface CardData {
  elicitation: { tabId: string; request: ElicitationRequest }
  permission: { tabId: string; request: PermissionRequest }
  askUser: { tabId: string; data: AskUserQuestionCard & { requestId: string } }
  mcpElicitation: McpElicitationData
}

interface Card<Type extends WidgetType> {
  requestId: string
  /** Answered here and sent; the card stays until its recipient's receipt. */
  resolved: boolean
  closed?: 'connection-lost'
  receiptDue?: number
  /** When the person was asked (ms). */
  since?: number
  type: Type
  data: CardData[Type]
}
export type ActiveWidget = { [Type in WidgetType]: Card<Type> }[WidgetType]

type ConnectorQuestion = Parameters<Parameters<KaminBridgeApi['onMcpElicitation']>[0]>[0]
/** A question of a connector that this client asks itself. */
export type McpElicitationData = Partial<ConnectorQuestion> & Pick<ConnectorQuestion, 'requestId'>

export const activeWidgets = signal<ActiveWidget[]>([])

// Reconcile only after the host finishes replaying. Keeping the original
// objects preserves focus and unsent input. An interrupted replay holds no
// strong references and the next start supersedes it.
let unseen: WeakSet<object> | undefined
export function beginQuestionSnapshot(): void {
  unseen = new WeakSet(activeWidgets.peek().filter(widget => !widget.closed).map(widget => widget.data))
}

/** `leaving` gets each card the host no longer has, while it is still here. */
export function endQuestionSnapshot(leaving: (card: ActiveWidget) => void): void {
  const stale = unseen
  unseen = undefined
  if (!stale) return
  const list = activeWidgets.peek()
  const kept = list.filter(widget => !stale.has(widget.data))
  for (const widget of list) if (stale.has(widget.data)) leaving(widget)
  if (kept.length !== list.length) activeWidgets.value = kept
}

/** What the host still has. A card it does not name was settled while this page was hidden. */
export function keepStanding(standing: StandingQuestion[], leaving: (card: ActiveWidget) => void): void {
  const known = new Set(standing.map(([channel, tabId, requestId]) => JSON.stringify([QUESTION_KINDS[channel], tabId ?? '', requestId])))
  const list = activeWidgets.peek()
  const kept = list.filter(card => card.closed || known.has(JSON.stringify([card.type, cardTab(card), card.requestId])))
  if (kept.length === list.length) return
  for (const card of list) if (!kept.includes(card)) leaving(card)
  activeWidgets.value = kept
}

// A question card is identified by its tab, its kind and its request id:
// request ids come from different sources (each server session, each tool) and
// can repeat across tabs, so the id alone never names one card.
export const cardTab = ({ data }: ActiveWidget): string => data.tabId ?? ''
const tabOf = cardTab
export function hasPendingQuestion(tabId: string): boolean {
  return activeWidgets.value.some(w => !w.resolved && !w.closed && (!tabOf(w) || tabOf(w) === tabId))
}

const same = (widget: ActiveWidget, tabId: string, type: WidgetType, requestId: string): boolean =>
  widget.requestId === requestId && widget.type === type && tabOf(widget) === tabId

/** Shows a question. A resend of the same card replaces it; every other
 *  pending question, of this tab or another, stays until it is answered. */
export function showQuestion<Type extends WidgetType>(tabId: string, type: Type, requestId: string, data: CardData[Type]): void {
  const list = activeWidgets.value
  const at = list.findIndex(widget => same(widget, tabId, type, requestId))
  // The sender's time survives a page reload; an older one names none.
  const asked = 'request' in data ? data.request.askedAt : 'data' in data ? data.data.askedAt : undefined
  const since = asked ?? list[at]?.since ?? Date.now()
  // The type of the card and its data come in as one pair.
  const card = { requestId, resolved: false, since, type, data } as ActiveWidget
  // A replay on reconnect may resend the same question. Keep the local
  // draft only for identical input, never for a changed schema or prompt.
  const previous = list[at]
  if (previous?.closed) return
  clearStreamRetry(tabId)
  if (previous && JSON.stringify(previous.data) === JSON.stringify(data)) {
    unseen?.delete(previous.data)
    if (!previous.resolved) return
    card.data = previous.data
  }
  activeWidgets.value = at < 0 ? [...list, card] : list.map((widget, i) => i === at ? card : widget)
}

/** The answer left this view: the card waits, disabled, for the receipt. */
export function markAnswered(tabId: string, type: WidgetType, requestId: string): void {
  const receiptDue = performance.now() + 30_000
  keptOnItsWay(tabId, type, requestId, true)
  activeWidgets.value = activeWidgets.value.map(widget =>
    same(widget, tabId, type, requestId) ? { ...widget, resolved: true, receiptDue } : widget)
}

// A local transport may report failure synchronously during send.
export function submitQuestion(tabId: string, type: WidgetType, requestId: string, send: () => void): void {
  if (activeWidgets.peek().some(widget => same(widget, tabId, type, requestId) && widget.resolved)) return
  markAnswered(tabId, type, requestId)
  try { send() } catch (error) {
    reopenQuestion(tabId, type, requestId)
    throw error
  }
}

// One timer for the earliest outstanding receipt. Updating a different card
// must never postpone this deadline or reopen a newer answer too early.
const nextReceipt = computed(() => activeWidgets.value.reduce((next, w) =>
  w.resolved ? Math.min(next, w.receiptDue ?? Infinity) : next, Infinity))

export function watchReceipts() {
  const due = nextReceipt.value
  if (!Number.isFinite(due)) return
  function check() {
    const now = performance.now()
    if (now < due) {
      timer = setTimeout(check, Math.ceil(due - now))
      return
    }
    activeWidgets.value = activeWidgets.value.map(w =>
      w.resolved && (w.receiptDue ?? Infinity) <= now ? { ...w, resolved: false, receiptDue: undefined } : w)
  }
  let timer = setTimeout(check, Math.max(0, Math.ceil(due - performance.now())))
  return () => clearTimeout(timer)
}

/** The answer did not reach the card's chat: the card can be answered again. */
export function reopenQuestion(tabId: string, type: WidgetType, requestId: string): boolean {
  if (!activeWidgets.value.some(widget => same(widget, tabId, type, requestId) && widget.resolved && !widget.closed)) return false
  keptOnItsWay(tabId, type, requestId, false)
  activeWidgets.value = activeWidgets.value.map(widget =>
    same(widget, tabId, type, requestId) && !widget.closed ? { ...widget, resolved: false, receiptDue: undefined } : widget)
  return true
}

/** Answered questions go; connection-closed questions stay as terminal cards.
 *  Without a type, settle any card of that tab and id. */
export function settleQuestion(tabId: string | undefined, requestId: string, type?: WidgetType, resolution?: { requestId: string; closed?: string }): void {
  if (resolution?.closed === 'connection-lost') {
    activeWidgets.value = activeWidgets.value.map(widget => widget.requestId === requestId &&
      (type === undefined || widget.type === type) && (tabId === undefined || tabOf(widget) === tabId)
      ? { ...widget, resolved: true, closed: 'connection-lost', receiptDue: undefined } : widget)
    return
  }
  const next = activeWidgets.value.filter(widget => !(widget.requestId === requestId &&
    (type === undefined || widget.type === type) && (tabId === undefined || tabOf(widget) === tabId)))
  if (next.length === activeWidgets.value.length) return
  for (const widget of activeWidgets.value) if (!next.includes(widget)) keptSettled(tabOf(widget), widget.type, requestId)
  activeWidgets.value = next
}

/** A closed tab's questions have no one left to answer them. */
export function forgetTabQuestions(tabId: string): void {
  if (activeWidgets.value.some(widget => tabOf(widget) === tabId))
    activeWidgets.value = activeWidgets.value.filter(widget => tabOf(widget) !== tabId)
}
