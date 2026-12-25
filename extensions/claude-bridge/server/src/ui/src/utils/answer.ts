import { signal, type Signal } from '@preact/signals'
import { createRequestOwner } from './latest-request'

export interface Answer<T> {
  value: T | null
  loading: boolean
  /** The last question was not answered: `value` is null, which is not "nothing". */
  failed: boolean
}

/** What a request shows. Only the last question publishes its answer: answers
 *  come in another order than they were asked for. */
export function createAnswer<Q extends unknown[], T>(
  read: (...question: Q) => Promise<T>,
): { shown: Signal<Answer<T>>; ask: (...question: Q) => Promise<void> } {
  const shown = signal<Answer<T>>({ value: null, loading: false, failed: false })
  const requests = createRequestOwner()
  return {
    shown,
    async ask(...question) {
      const token = requests.begin()
      shown.value = { ...shown.value, loading: true }
      const next = await read(...question).then(
        (value) => ({ value, loading: false, failed: false }),
        () => ({ value: null, loading: false, failed: true }),
      )
      if (requests.isCurrent(token)) shown.value = next
    },
  }
}
