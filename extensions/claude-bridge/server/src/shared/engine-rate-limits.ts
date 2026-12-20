// ============================================================================
// Plan limits of an engine's server account, as the dashboard shows them.
//
// A subscription bills by usage windows, not per token: a primary (short,
// e.g. 5 h) and a secondary (weekly) window, each with the percent used and
// its reset time, possibly in several named buckets. Each engine's account
// driver (engine/admin-driver.ts) reads its own source into this shape; only
// what the engine reports is shown, a missing window stays missing.
// ============================================================================

export interface EngineLimitWindow {
  usedPercent: number
  windowMinutes: number | null
  /** Epoch ms of the reset, or null. */
  resetsAt: number | null
}

export interface EngineLimitBucket {
  id: string | null
  name: string | null
  primary: EngineLimitWindow | null
  secondary: EngineLimitWindow | null
  reached: string | null
}

export interface EngineRateLimits {
  /** The account's main bucket and any additional named buckets. */
  buckets: EngineLimitBucket[]
  credits: { hasCredits: boolean; unlimited: boolean; balance: string | null } | null
  planType: string | null
  /** False when the backend refuses ordinary usage now; null = unknown. */
  usageAllowed: boolean | null
  readAt: number
}

/** "5-hour limit", "Weekly limit", … from the window length the engine reports. */
export function limitWindowLabel(minutes: number | null, fallback: string): string {
  if (!minutes || minutes <= 0) return fallback
  if (minutes === 7 * 24 * 60) return 'Weekly limit'
  if (minutes % (24 * 60) === 0) return `${minutes / (24 * 60)}-day limit`
  if (minutes % 60 === 0) return `${minutes / 60}-hour limit`
  return `${minutes}-minute limit`
}

/** One reading of an app-server answer for both account cards and chats: the
 *  plan it reports with its windows. */
export function codexLimitView(limits: EngineRateLimits) {
  return { plan: limits.planType, windows: codexLimitWindows(limits) }
}

/** One interpretation of app-server windows for both account cards and chats. */
export function codexLimitWindows(limits: EngineRateLimits) {
  return limits.buckets.flatMap((bucket, b) =>
    [bucket.primary, bucket.secondary].flatMap((window, slot) =>
      window
        ? [
            {
              id: `${bucket.id ?? b}:${slot}`,
              chatId:
                window.windowMinutes === 300
                  ? 'five_hour'
                  : window.windowMinutes === 7 * 24 * 60
                    ? 'seven_day'
                    : `codex_${slot ? 'secondary' : 'primary'}`,
              label: limitWindowLabel(window.windowMinutes, slot ? 'Secondary limit' : 'Primary limit'),
              scope: bucket.name || (bucket.id === 'codex' ? 'All models' : bucket.id || 'Scope not specified'),
              usedPercent: window.usedPercent,
              resetsAt: window.resetsAt === null ? null : new Date(window.resetsAt).toISOString(),
            },
          ]
        : [],
    ),
  )
}
