// Владелец диалога сообщает состояние конкретного вызова через async-контекст.
// Несколько одновременных диалогов держат билет до ответа на последний.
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
