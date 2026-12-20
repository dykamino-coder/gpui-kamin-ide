/** Account data at the provider boundary. Percentages always mean used. */
export interface EngineAccountSnapshot {
  state?: 'signed-out' | 'signed-in-empty' | 'signed-in-limits' | 'request-error' | 'cli-unavailable'
  usageAllowed?: boolean | null
  credits?: { hasCredits: boolean; unlimited: boolean; balance: string | null } | null
  reached?: { scope: string; reason: string }[]
  email: string | null
  plan: string | null
  tokenExpiresAt?: string | null
  signInExpiresAt?: string | null
  windows: {
    id: string
    label: string
    scope: string
    usedPercent: number
    resetsAt: string | null
    resetText?: string | null
    stale?: boolean
  }[]
  notReported?: { id: string; label: string; cli: string; detail: string }[]
  observedAt: string | null
  errors: string[]
}

/** One final account-state transition for every registered provider. */
export function normalizeAccountSnapshot(
  snapshot: EngineAccountSnapshot,
  account: { loggedIn: boolean | null; error: string | null },
  cli?: { available: boolean },
): EngineAccountSnapshot {
  if (cli?.available === false || snapshot.state === 'cli-unavailable')
    return { email: null, plan: null, windows: [], observedAt: null, errors: [], state: 'cli-unavailable' }
  const errors = [...new Set([...snapshot.errors, ...(account.error ? [account.error] : [])])]
  if (account.loggedIn === false && !account.error)
    return { email: null, plan: null, windows: [], observedAt: null, errors: [], state: 'signed-out' }
  return {
    ...snapshot,
    errors,
    state:
      errors.length || account.loggedIn === null
        ? 'request-error'
        : snapshot.windows.length
          ? 'signed-in-limits'
          : 'signed-in-empty',
  }
}
