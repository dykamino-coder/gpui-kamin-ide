// A question or a plan the person leaves without an answer: Escape in its card,
// or the turn it belongs to was stopped. What they had typed there is theirs:
// it goes to the chat's input, as a queued message does.
import { useLayoutEffect, useRef } from 'preact/hooks'
import type { RefObject } from 'preact'
import { typedWords } from '../components/widgets/question-draft'
import { activeWidgets, cardTab, type ActiveWidget, type WidgetType } from '../signals/widgets'
import { returnToDraft } from './draft-owner'
import { forgetKept, takeLeft } from './kept-answers'
import { tabs } from '../signals/tabs'

/** The words typed into the card. A connector's form holds values for the
 *  connector, not words for the chat. */
function typedText({ type, data }: ActiveWidget): string {
  if (type === 'askUser') return typedWords(data)
  if (type !== 'elicitation' || data.request.connector || data.request.toolName === 'elicitation') return ''
  return typedWords(data)
}

const given = new WeakSet<object>()

/** Call before the card goes. An answer that was sent stays an answer. */
export function returnTyped(tabId: string, type: WidgetType, requestId: string): void {
  const card = activeWidgets.peek().find(widget => widget.requestId === requestId && widget.type === type && widget.data?.tabId === tabId)
  if (!card) return
  const text = typedText(card)
  forgetKept(tabId, type, requestId)
  if (!text || card.resolved || given.has(card.data)) return
  given.add(card.data)
  returnToDraft(tabId, `question:${crypto.randomUUID()}`, { text, attachments: [] })
}

/** A card can go while no page of the chat is there. Call when the host has said which ones stand. */
export function returnLeft(): void {
  const open = (tabId: string): boolean => tabs.peek().some(tab => tab.id === tabId)
  for (const { tabId, words } of takeLeft(activeWidgets.peek(), open))
    returnToDraft(tabId, `question:${crypto.randomUUID()}`, { text: words, attachments: [] })
}

interface Leave {
  leave(): void
  /** What the card shows, for a card the turn goes on without. */
  goesOn?: object
}

const leaves = new WeakMap<Element, () => Leave>()
const CARD = 'data-question-card'

/** For the root of a card: `leave` answers that the person goes on without it.
 *  The turn stops with a question or a plan. A connector's form is only
 *  cancelled and the turn goes on: such a card names itself in `goesOn`. */
export function useQuestionLeave(leave: () => void, goesOn?: object): { ref: RefObject<HTMLDivElement | null>; [CARD]: true } {
  const ref = useRef<HTMLDivElement>(null)
  const latest = useRef<Leave>({ leave })
  latest.current = { leave, goesOn }
  useLayoutEffect(() => { leaves.set(ref.current!, () => latest.current) }, [])
  return { ref, [CARD]: true }
}

/** The way out of the card that holds this element. */
export function questionLeave(element: Element | null): Leave | undefined {
  const card = element?.closest?.(`[${CARD}]`)
  return card ? leaves.get(card)?.() : undefined
}

/** The connector's form this chat waits on before anything else. The console
 *  gives it the keyboard, so its Escape works from the chat's input too. */
export function formInFront(tabId: string): Leave | undefined {
  const front = activeWidgets.peek().find(widget => cardTab(widget) === tabId && !widget.resolved && !widget.closed)
  return front && [...document.querySelectorAll(`[${CARD}]`)].map(questionLeave).find(card => card?.goesOn === front.data)
}
