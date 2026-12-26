// A question or a plan the person leaves without an answer: Escape in its card,
// or the turn it belongs to was stopped. What they had typed there is theirs:
// it goes to the chat's input, as a queued message does.
import { useLayoutEffect, useRef } from 'preact/hooks'
import type { RefObject } from 'preact'
import { schemaField, schemaProperties } from '../components/widgets/schema-answer'
import { typedAnswers, typedForm } from '../components/widgets/question-draft'
import { activeWidgets, type ActiveWidget, type WidgetType } from '../signals/widgets'
import { returnToDraft } from './draft-owner'

/** The words typed into the card. A connector's form holds values for the
 *  connector, not words for the chat. */
function typedText({ type, data }: ActiveWidget): string {
  if (type === 'askUser') return typedAnswers(data).filter(text => text.trim()).join('\n')
  if (type !== 'elicitation' || data.request.connector || data.request.toolName === 'elicitation') return ''
  const { response, fields } = typedForm(data)
  const asked = Object.entries(schemaProperties(data.request.requestedSchema) ?? {})
  const words = asked.length ? asked.filter(([key, field]) => schemaField(key, field).type === 'text').map(([key]) => fields[key] ?? '') : [response]
  return words.filter(text => text.trim()).join('\n')
}

const given = new WeakSet<object>()

/** Call before the card goes. An answer that was sent stays an answer. */
export function returnTyped(tabId: string, type: WidgetType, requestId: string): void {
  const card = activeWidgets.peek().find(widget => widget.requestId === requestId && widget.type === type && widget.data?.tabId === tabId)
  if (!card || card.resolved || given.has(card.data)) return
  const text = typedText(card)
  if (!text) return
  given.add(card.data)
  returnToDraft(tabId, `question:${crypto.randomUUID()}`, { text, attachments: [] })
}

const leaves = new WeakMap<Element, () => void>()
const CARD = 'data-question-card'

/** For the root of a card: `leave` answers that the person goes on without it. */
export function useQuestionLeave(leave: () => void): { ref: RefObject<HTMLDivElement | null>; [CARD]: true } {
  const ref = useRef<HTMLDivElement>(null)
  const latest = useRef(leave)
  latest.current = leave
  useLayoutEffect(() => { leaves.set(ref.current!, () => latest.current()) }, [])
  return { ref, [CARD]: true }
}

/** The way out of the card that holds this element. */
export function questionLeave(element: Element | null): (() => void) | undefined {
  const card = element?.closest?.(`[${CARD}]`)
  return card ? leaves.get(card) : undefined
}
