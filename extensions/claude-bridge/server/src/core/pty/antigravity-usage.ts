// The quota of the server's shared Antigravity account, read the way agy
// itself reports it: its `/usage` command in print mode with JSON output
// (`agy --output-format json -p /usage`). The command runs no model turn
// (agy 1.5.20, the pinned one, and 1.5.21 answer with num_turns 0; on 1.5.20
// the quota did not drop over /usage, /model, /usage) and returns command.data.groups[].buckets[] {id, name, description, window,
// remaining_fraction, reset_time}. One source for the engine card, also before
// any chat ran.
import type { EngineCardDetails } from '@kamin/bridge-contracts/dashboard-engines'
import { runAntigravityCommand } from './antigravity-catalog'
import { accountRequestError } from '../engine/account-error'

type Quotas = NonNullable<EngineCardDetails['quotas']>

const USAGE_TTL_MS = 5 * 60_000
const FAILURE_TTL_MS = 30_000
let usage: { at: number; buckets: AgyBucket[] } | undefined
let failedAt = 0
let failure = 'Antigravity usage is unavailable'
let loading: Promise<{ at: number; buckets: AgyBucket[] }> | undefined

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '')

/** One quota bucket as agy reports it (live 1.5.21, 02.12: groups "Gemini
 *  Models" with ids gemini-5h / gemini-weekly and "Claude and GPT models" with
 *  3p-5h / 3p-weekly; window "5h" or "weekly"; reset_time "MM/DD/YYYY
 *  HH:MM:SS", 01/01/1970 for a window not started). */
export interface AgyBucket {
  id: string
  group: string
  /** The models the group counts, as its description lists them ("Models
   *  within this group: Gemini 4 Neon, …"). */
  groupModels: string[]
  label: string
  description: string
  window: string
  /** Remaining share, 0..1. */
  remaining: number
  resetsAt: string | null
}

/** agy's reset time (UTC, "MM/DD/YYYY HH:MM:SS") as ISO; the epoch and an
 *  unknown shape give none. */
export function agyResetTime(value: unknown): string | null {
  if (typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value)) {
    const at = Date.parse(value)
    return at > 0 && Number.isFinite(at) ? new Date(at).toISOString() : null
  }
  const match = typeof value === 'string' && /^(\d\d)\/(\d\d)\/(\d{4}) (\d\d):(\d\d):(\d\d)$/.exec(value)
  if (!match) return null
  const [, month, day, year, hour, minute, second] = match.map(Number)
  const at = Date.UTC(year!, month! - 1, day!, hour!, minute!, second!)
  return at > 0 && Number.isFinite(at) ? new Date(at).toISOString() : null
}

/** The model names a group's description lists (live 1.5.20/1.5.21: "Models
 *  within this group: Claude Opus 5.5, Claude Sonnet 5.5"). */
function groupModels(description: unknown): string[] {
  const list = /Models within this group:\s*([^\n]+)/i.exec(text(description, 2000))?.[1] ?? ''
  return list
    .split(',')
    .map((name) => name.trim().replace(/\.$/, ''))
    .filter(Boolean)
    .slice(0, 50)
}

/** The buckets of agy's JSON answer; an unknown shape gives none. */
export function parseAgyBuckets(stdout: string): AgyBucket[] {
  let answer: unknown
  try {
    answer = JSON.parse(stdout.slice(stdout.indexOf('{')))
  } catch {
    return []
  }
  const data = record(answer) && record(answer.command) ? answer.command.data : undefined
  const groups = record(data) && Array.isArray(data.groups) ? data.groups : []
  return groups.flatMap((group: unknown) =>
    record(group) && Array.isArray(group.buckets)
      ? group.buckets.flatMap((bucket: unknown) =>
          record(bucket) && typeof bucket.remaining_fraction === 'number' && text(bucket.name, 80)
            ? [
                {
                  id: text(bucket.id, 80),
                  group: text(group.name, 80),
                  groupModels: groupModels(group.description),
                  label: text(bucket.name, 80),
                  description: text(bucket.description, 160),
                  window: text(bucket.window, 40),
                  remaining: Math.min(1, Math.max(0, bucket.remaining_fraction)),
                  resetsAt: agyResetTime(bucket.reset_time),
                },
              ]
            : [],
        )
      : [],
  )
}

const quota = (bucket: AgyBucket): Quotas[number] => ({
  label: bucket.label,
  description: [bucket.group, bucket.description || bucket.window].filter(Boolean).join(' — '),
  remaining: Math.round(bucket.remaining * 100),
  limit: 100,
  unit: '%',
})

/** The buckets as the engine card shows them. */
export function parseAgyUsage(stdout: string): Quotas {
  return parseAgyBuckets(stdout).map(quota)
}

/** The windows of the chat's model in the chat's limits row: those of the
 *  group whose description lists the model's name (`modelName`, agy's name of
 *  the family); a model no group names shows none rather than another group's.
 *  The 5-hour and weekly windows take the ids the Claude status line uses, so
 *  the row labels them 5h and 7d. */
export function agyUsageWindows(
  buckets: readonly AgyBucket[],
  modelName: string | null | undefined,
  countdowns?: ReadonlyMap<string, string>,
) {
  const name = modelName?.trim().toLowerCase()
  const ids: Record<string, string> = { '5h': 'five_hour', weekly: 'seven_day' }
  return buckets.flatMap((bucket) =>
    !!name && bucket.groupModels.some((listed) => listed.toLowerCase() === name) && ids[bucket.window]
      ? [
          {
            id: ids[bucket.window]!,
            label: `${bucket.group} ${bucket.window}`,
            percent: Math.round((1 - bucket.remaining) * 1000) / 10,
            resetsAt: bucket.resetsAt ?? countdowns?.get(bucket.id) ?? null,
          },
        ]
      : [],
  )
}

const listeners = new Set<() => void>()

/** Calls `listener` after every successful read, whoever asked for it, until
 *  `signal` aborts. The quota belongs to the shared account, so each open
 *  chat's limits row follows any read, not only its own turns. */
export function onAntigravityUsage(listener: () => void, signal: AbortSignal): void {
  if (signal.aborted) return
  listeners.add(listener)
  signal.addEventListener('abort', () => listeners.delete(listener), { once: true })
}

/** The last read, however old; undefined before the first one. */
export function lastAntigravityUsage(): { at: string; buckets: Quotas } | undefined {
  return usage && { at: new Date(usage.at).toISOString(), buckets: usage.buckets.map(quota) }
}

/** The last read with agy's own buckets, for a chat's limits row. */
export function lastAntigravityBuckets(): { at: string; buckets: AgyBucket[] } | undefined {
  return usage && { at: new Date(usage.at).toISOString(), buckets: usage.buckets }
}

export function cachedAntigravityUsage(): boolean {
  return !!usage && Date.now() - usage.at < USAGE_TTL_MS
}

/** One read at a time, kept 5 minutes; within 30 s of a failure it fails at
 *  once unless `fresh` asks again. */
export function loadAntigravityUsage(fresh = false): Promise<{ at: string; buckets: Quotas }> {
  if (!fresh && !failedAt && cachedAntigravityUsage()) return Promise.resolve(lastAntigravityUsage()!)
  if (!fresh && !loading && Date.now() - failedAt < FAILURE_TTL_MS) return Promise.reject(new Error(failure))
  loading ??= runAntigravityCommand(['--output-format', 'json', '-p', '/usage'])
    .then(parseAgyBuckets)
    .then((buckets) => {
      if (!buckets.length) {
        throw new Error('CLI returned invalid JSON usage response')
      }
      failedAt = 0
      usage = { at: Date.now(), buckets }
      for (const listener of listeners) {
        try {
          listener()
        } catch {
          // One chat's failed row must not keep the others on the old figure.
        }
      }
      return usage
    })
    .catch((error) => {
      failedAt = Date.now()
      failure = accountRequestError(error, 'Antigravity usage request')
      throw new Error(failure)
    })
    .finally(() => (loading = undefined))
  return loading.then(() => lastAntigravityUsage()!)
}

/** The account was signed out: its quotas are no longer this server's. */
/** @lintignore Used only through a dynamic import, which knip does not follow. */
export function forgetAntigravityUsage(): void {
  usage = undefined
}

export function resetAntigravityUsageForTests(): void {
  listeners.clear()
  usage = undefined
  failedAt = 0
  loading = undefined
}
