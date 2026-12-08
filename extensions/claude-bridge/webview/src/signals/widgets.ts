import { signal } from '@preact/signals'

export type WidgetType = 'elicitation' | 'permission' | 'askUser' | 'mcpElicitation'

export interface ActiveWidget {
  requestId: string
  /** Answered here and sent; the card stays until its recipient's receipt. */
  resolved: boolean
  type: WidgetType
  data: any
}

export const activeWidgets = signal<ActiveWidget[]>([])

// A question card is identified by its tab, its kind and its request id:
// request ids come from different sources (each server session, each tool) and
// can repeat across tabs, so the id alone never names one card.
const tabOf = (widget: ActiveWidget): string => widget.data?.tabId ?? ''
const same = (widget: ActiveWidget, tabId: string, type: WidgetType, requestId: string): boolean =>
  widget.requestId === requestId && widget.type === type && tabOf(widget) === tabId

/** Shows a question. A resend of the same card replaces it; every other
 *  pending question, of this tab or another, stays until it is answered. */
export function showQuestion(tabId: string, type: WidgetType, requestId: string, data: any): void {
  const card: ActiveWidget = { requestId, resolved: false, type, data }
  const list = activeWidgets.value
  const at = list.findIndex(widget => same(widget, tabId, type, requestId))
  activeWidgets.value = at < 0 ? [...list, card] : list.map((widget, i) => i === at ? card : widget)
}

/** The answer left this view: the card waits, disabled, for the receipt. */
export function markAnswered(tabId: string, type: WidgetType, requestId: string): void {
  activeWidgets.value = activeWidgets.value.map(widget =>
    same(widget, tabId, type, requestId) ? { ...widget, resolved: true } : widget)
}

/** The answer did not reach the card's chat: the card can be answered again. */
export function reopenQuestion(tabId: string, type: WidgetType, requestId: string): boolean {
  if (!activeWidgets.value.some(widget => same(widget, tabId, type, requestId) && widget.resolved)) return false
  activeWidgets.value = activeWidgets.value.map(widget =>
    same(widget, tabId, type, requestId) ? { ...widget, resolved: false } : widget)
  return true
}

/** The recipient's receipt: the question is settled (answered, cancelled or
 *  no longer known) and its card goes. Without a type, any card of that tab
 *  and id goes (a host that resolves questions of every kind). */
export function settleQuestion(tabId: string | undefined, requestId: string, type?: WidgetType): void {
  const next = activeWidgets.value.filter(widget => !(widget.requestId === requestId &&
    (type === undefined || widget.type === type) && (tabId === undefined || tabOf(widget) === tabId)))
  if (next.length !== activeWidgets.value.length) activeWidgets.value = next
}

/** A closed tab's questions have no one left to answer them. */
export function forgetTabQuestions(tabId: string): void {
  if (activeWidgets.value.some(widget => tabOf(widget) === tabId))
    activeWidgets.value = activeWidgets.value.filter(widget => tabOf(widget) !== tabId)
}
