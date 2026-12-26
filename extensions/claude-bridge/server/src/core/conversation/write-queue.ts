import type { NativeSession } from './continuation-context'

/** The last step of each queue; an empty queue is dropped. */
const queues = new Map<string, Promise<unknown>>()

/** Run `step` after the steps already waiting under `key`. */
export function serialized<T>(key: string, step: () => Promise<T>): Promise<T> {
  const prev = queues.get(key) ?? Promise.resolve()
  const next = prev.then(step, step)
  const tail = next.catch(() => {})
  queues.set(key, tail)
  void tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key)
  })
  return next
}

/** The write queue of one native session: readying it for resume (a repair of
 *  its file) and every write into it run one at a time. */
export function nativeKey(target: Pick<NativeSession, 'engine' | 'nativeId'>): string {
  return `native\0${target.engine}\0${target.nativeId}`
}

/** Run `step` in the write queue of a native session. */
export function nativeSerialized<T>(
  target: Pick<NativeSession, 'engine' | 'nativeId'>,
  step: () => Promise<T>,
): Promise<T> {
  return serialized(nativeKey(target), step)
}
