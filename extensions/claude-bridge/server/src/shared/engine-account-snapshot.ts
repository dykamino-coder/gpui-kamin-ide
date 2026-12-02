/** Account data at the provider boundary. Percentages always mean used. */
export interface EngineAccountSnapshot {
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
