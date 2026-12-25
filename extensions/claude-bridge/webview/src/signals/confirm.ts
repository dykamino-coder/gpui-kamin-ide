// A question the person answers before something is deleted. A page asks here;
// ConfirmModalHost shows the question, whichever root of the page it is in.
import { signal } from '@preact/signals'

export interface ConfirmOptions {
  title: string
  text: string
  /** "Delete" by default. */
  confirmLabel?: string
}

/** The question on screen, with the answer owed to who asked. */
export const confirmRequest = signal<(ConfirmOptions & { answer(value: boolean): void }) | null>(null)

/** Ends the question on screen, if there is one. */
export function answerConfirm(value: boolean): void {
  const request = confirmRequest.peek()
  confirmRequest.value = null
  request?.answer(value)
}

/** True when the person agreed. Every question gets an answer: false too when a
 *  newer one takes its place, or when the page that shows it goes away. */
export function askToConfirm(options: ConfirmOptions): Promise<boolean> {
  return new Promise(answer => {
    answerConfirm(false)
    confirmRequest.value = { ...options, answer }
  })
}
