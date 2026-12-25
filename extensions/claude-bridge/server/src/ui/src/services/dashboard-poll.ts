// One polled data set of the dashboard: at most one request in flight, an
// answer applied only if no newer measurement was applied first, and the time
// of the last success kept for display (audit J3).

export interface PollState {
  lastSuccessAt: number | null
  error: string | null
}

export interface PollOptions {
  now?: () => number
  /** A request older than this no longer blocks a new one; its late answer is
   *  dropped if a newer one was applied first. */
  stuckMs?: number
}

/** Returns a trigger; it answers false when a request is already in flight. */
export function createPoll<T>(
  load: () => Promise<T>,
  apply: (value: T) => void,
  state: { value: PollState },
  options: PollOptions = {},
): () => boolean {
  const now = options.now ?? Date.now
  const stuckMs = options.stuckMs ?? 30_000
  let issued = 0
  let applied = 0
  let inFlight: { version: number; startedAt: number } | null = null
  return () => {
    if (inFlight && now() - inFlight.startedAt < stuckMs) return false
    const version = ++issued
    inFlight = { version, startedAt: now() }
    load()
      .then(
        (value) => {
          if (version <= applied) return
          applied = version
          apply(value)
          state.value = { lastSuccessAt: now(), error: null }
        },
        (error: unknown) => {
          if (version <= applied) return
          state.value = { ...state.value, error: error instanceof Error ? error.message : String(error) }
        },
      )
      .finally(() => {
        if (inFlight?.version === version) inFlight = null
      })
    return true
  }
}

/** "12s ago", with the last error; stale when it failed or is over 15 s old. */
export function pollAge(state: PollState, now: number): { text: string; stale: boolean } {
  if (state.lastSuccessAt === null)
    return state.error ? { text: state.error, stale: true } : { text: '—', stale: false }
  const sec = Math.max(0, Math.floor((now - state.lastSuccessAt) / 1000))
  const age = sec < 60 ? `${sec}s ago` : sec < 3600 ? `${Math.floor(sec / 60)}m ago` : `${Math.floor(sec / 3600)}h ago`
  return { text: state.error ? `${age} · ${state.error}` : age, stale: !!state.error || sec > 15 }
}
