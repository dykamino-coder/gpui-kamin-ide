import { signal } from '@preact/signals'

// A tab switch unmounts its form. Keep input only while this view owns the
// pending card. A replacement question with the same ID starts empty.
function drafts<T>(create: (count: number) => T) {
  const pending = new WeakMap<object, T>()
  return (card: object, count = 0): T => {
    let draft = pending.get(card)
    if (!draft) {
      draft = create(count)
      pending.set(card, draft)
    }
    return draft
  }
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
