// One polled data set of the dashboard: at most one request in flight, an
// answer applied only if it still owns the request, and the time
// of the last success kept for display (audit J3).
import { errorText } from '@kamin/bridge-contracts/error-text'

export interface PollState {
  lastSuccessAt: number | null
  error: string | null
}

export interface PollOptions {
  now?: () => number
  /** A request older than this can be replaced by a new one. */
  stuckMs?: number
}

/** Returns a trigger; it answers false when a request is already in flight. */
export function createPoll<T>(
  load: () => Promise<T>,
  apply: (value: T) => void,
  state: { value: PollState },
  options: PollOptions = {},
) {
  const now = options.now ?? Date.now
  const stuckMs = options.stuckMs ?? 30_000
  let inFlight: { startedAt: number } | null = null
  const poll = () => {
    if (inFlight && now() - inFlight.startedAt < stuckMs) return false
    const request = { startedAt: now() }
    inFlight = request
    load()
      .then(
        (value) => {
          if (inFlight !== request) return
          apply(value)
          state.value = { lastSuccessAt: now(), error: null }
        },
        (error: unknown) => {
          if (inFlight !== request) return
          state.value = { ...state.value, error: errorText(error) }
        },
      )
      .finally(() => {
        if (inFlight === request) inFlight = null
      })
    return true
  }
  poll.invalidate = () => {
    inFlight = null
  }
  return poll
}

/** "12s ago", with the last error; stale when it failed or is over 15 s old. */
export function pollAge(state: PollState, now: number): { text: string; stale: boolean } {
  if (state.lastSuccessAt === null)
    return state.error ? { text: state.error, stale: true } : { text: '—', stale: false }
  const sec = Math.max(0, Math.floor((now - state.lastSuccessAt) / 1000))
  const age = sec < 60 ? `${sec}s ago` : sec < 3600 ? `${Math.floor(sec / 60)}m ago` : `${Math.floor(sec / 3600)}h ago`
  return { text: state.error ? `${age} · ${state.error}` : age, stale: !!state.error || sec > 15 }
}
