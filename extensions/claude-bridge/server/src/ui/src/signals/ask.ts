import { signal } from '@preact/signals'

/** What the page's own dialog shows. A native confirm() or alert() stops the
 *  whole tab, the live numbers included. */
export interface Question {
  title: string
  text: string
  /** The button that agrees; a notice has none and only closes. */
  action?: string
}

interface Asked extends Question {
  answer: (agreed: boolean) => void
}

export const asked = signal<Asked | null>(null)

function show(question: Question): Promise<boolean> {
  // A second question replaces the first one, which is then declined.
  asked.value?.answer(false)
  return new Promise((resolve) => {
    asked.value = {
      ...question,
      answer: (agreed) => {
        asked.value = null
        resolve(agreed)
      },
    }
  })
}

/** True only when the person pressed the agreeing button. */
export const ask = (question: Required<Question>): Promise<boolean> => show(question)

/** Says that something went wrong. */
export const tell = (title: string, text: string): void => void show({ title, text })
