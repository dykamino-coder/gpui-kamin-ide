// The owner of a dialog tells the state of its call through the async context.
// Several dialogs at once hold the ticket until the last one is answered.
import { AsyncLocalStorage } from 'node:async_hooks'

export type HumanWait = (waiting: boolean) => void
const current = new AsyncLocalStorage<HumanWait>()
export function invokeHumanWait(): HumanWait { return current.getStore() ?? (() => {}) }
export function withHumanWait<T>(notify: HumanWait, action: () => T): T {
  let count = 0
  return current.run(waiting => {
    const before = count
    count = Math.max(0, count + (waiting ? 1 : -1))
    if (!!before !== !!count) notify(count > 0)
  }, action)
}
