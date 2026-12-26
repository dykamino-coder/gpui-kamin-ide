import { signal } from '@preact/signals'

// A tab switch unmounts its form. Keep input only while this view owns the
// pending card. A replacement question with the same ID starts empty.
function drafts<T>(create: (count: number) => T) {
  const pending = new WeakMap<object, T>()
  const inputOf = (card: object, count = 0): T => {
    let draft = pending.get(card)
    if (!draft) {
      draft = create(count)
      pending.set(card, draft)
    }
    return draft
  }
  return Object.assign(inputOf, { peek: (card: object) => pending.get(card) })
}

export const formDraft = drafts(() => ({
  fieldValues: signal<Record<string, string>>({}),
  simpleResponse: signal(''),
}))

type Answer = { selected: number | null, picked: number[], text: string }

export const choiceDraft = drafts(count => ({
  activeTab: signal(0),
  answers: signal(Array.from({ length: count }, (): Answer => ({ selected: null, picked: [], text: '' }))),
}))

/** What was typed into a card so far, without making it a draft. */
export const typedAnswers = (card: object): string[] =>
  choiceDraft.peek(card)?.answers.peek().map(answer => answer.text) ?? []
export function typedForm(card: object): { response: string; fields: Record<string, string> } {
  const draft = formDraft.peek(card)
  return { response: draft?.simpleResponse.peek() ?? '', fields: draft?.fieldValues.peek() ?? {} }
}
