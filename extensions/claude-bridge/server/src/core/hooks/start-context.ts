import type { RegisteredHook } from './types'
import type { PtySession } from '../types/pty'
import { registeredTimers } from '../utils/registered-timers'

const { setTimeout, clearTimeout } = registeredTimers('core.hooks.start-context')

/** Don't extend a short command's wait to cover local transport and output drain. */
export function startDeadline(hooks?: readonly RegisteredHook[]) {
  const seconds = hooks ? Math.max(...hooks.map(({ handler }) => handler.timeout ?? Infinity)) : Infinity
  return Date.now() + Math.min(5, seconds) * 1000
}

/** Only the first message has a wait budget. A hook keeps its own timeout. */
export async function waitForStart<T>(work: Promise<T>, deadline: number): Promise<T | undefined> {
  const left = deadline - Date.now()
  if (left <= 0) return Promise.race([work, undefined])
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(resolve, left)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

interface Start {
  deadline: number
  ready: Map<number, string>
  done: Promise<unknown>
  complete?: boolean
}

const starts = new WeakMap<PtySession, Start>()

export async function observeStart(session: PtySession, deadline: number, answers: Promise<string | undefined>[]) {
  if (!answers.length) {
    starts.delete(session)
    return
  }
  const ready = new Map<number, string>()
  const done = Promise.all(
    answers.map(async (answer, index) => {
      const text = await answer
      if (text) ready.set(index, text)
    }),
  )
  const start: Start = { deadline, ready, done }
  starts.set(session, start)
  await done
  start.complete = true
  if (!ready.size && starts.get(session) === start) starts.delete(session)
}

/** Keep declaration order within each delivery. A receipt consumes only the
 * captured answers, even if more arrived while the request was in flight. */
export async function pendingStart(session: PtySession): Promise<{ context: string[]; delivered(): void } | undefined> {
  const start = starts.get(session)
  if (!start) return
  if (!start.complete) await waitForStart(start.done, start.deadline)
  if (starts.get(session) !== start) return pendingStart(session)
  const answers = [...start.ready].sort(([a], [b]) => a - b)
  if (!answers.length) return
  return {
    context: answers.map(([, text]) => text),
    delivered() {
      for (const [index] of answers) start.ready.delete(index)
      if (start.complete && !start.ready.size && starts.get(session) === start) starts.delete(session)
    },
  }
}
