import { effect, signal } from '@preact/signals'
import { keepInput, keptFor } from '../../lib/kept-answers'
import { schemaField, schemaProperties } from './schema-answer'

// A tab switch unmounts its form. Keep input only while this view owns the
// pending card. A replacement question with the same ID starts empty.
// What is entered is written down too, for a page that starts again.
function drafts<T>(create: (count: number, kept: unknown) => T, entered: (draft: T, card: object) => { input: unknown; words: string }) {
  const pending = new WeakMap<object, T>()
  const inputOf = (card: object, count = 0): T => {
    const known = pending.get(card)
    if (known) return known
    const draft = create(count, keptFor(card)?.input)
    pending.set(card, draft)
    effect(() => {
      const { input, words } = entered(draft, card)
      keepInput(card, input, words)
    })
    return draft
  }
  return Object.assign(inputOf, { peek: (card: object) => pending.get(card) })
}

interface Form { fields: Record<string, string>; response: string }

/** The words among what was entered. A choice from a list is none. */
export function formWords(schema: Record<string, unknown> | undefined, { fields, response }: Form): string {
  const asked = Object.entries(schemaProperties(schema) ?? {})
  const words = asked.length ? asked.filter(([key, field]) => schemaField(key, field).type === 'text').map(([key]) => fields[key] ?? '') : [response]
  return words.filter(text => text.trim()).join('\n')
}

export const formDraft = drafts((_, kept) => {
  const form = kept as Form | undefined
  return { fieldValues: signal<Record<string, string>>(form?.fields ?? {}), simpleResponse: signal(form?.response ?? '') }
}, (draft, card) => {
  const form = { fields: draft.fieldValues.value, response: draft.simpleResponse.value }
  const any = form.response || Object.values(form.fields).some(Boolean)
  const { request } = card as { request?: { requestedSchema?: Record<string, unknown> } }
  return { input: any ? form : undefined, words: formWords(request?.requestedSchema, form) }
})

type Answer = { selected: number | null, picked: number[], text: string }
const answerWords = (answers: Answer[]): string => answers.map(answer => answer.text).filter(text => text.trim()).join('\n')

export const choiceDraft = drafts((count, kept) => {
  const choice = kept as { tab: number; answers: Answer[] } | undefined
  const same = choice?.answers.length === count ? choice : undefined
  return {
    activeTab: signal(same?.tab ?? 0),
    answers: signal(same?.answers ?? Array.from({ length: count }, (): Answer => ({ selected: null, picked: [], text: '' }))),
  }
}, draft => {
  const answers = draft.answers.value, tab = draft.activeTab.value
  const any = answers.some(answer => answer.text || answer.selected !== null || answer.picked.length)
  return { input: any ? { tab, answers } : undefined, words: answerWords(answers) }
})

/** What was typed into a card so far, without making it a draft. A card this
 *  page has not drawn yet has what is written down for it. An answer that was
 *  sent is none, unless it was changed since or came back undelivered. */
export function typedWords(card: object): string {
  const kept = keptFor(card)
  if (kept?.sent) return ''
  const choice = choiceDraft.peek(card), form = formDraft.peek(card)
  if (choice) return answerWords(choice.answers.peek())
  if (form) return formWords((card as { request?: { requestedSchema?: Record<string, unknown> } }).request?.requestedSchema,
    { fields: form.fieldValues.peek(), response: form.simpleResponse.peek() })
  return kept?.words ?? ''
}