// The quota of the server's shared Antigravity account, read the way agy
// itself reports it: its `/usage` command in print mode with JSON output
// (`agy --output-format json -p /usage`). The command runs no model turn
// (agy 1.5.21 answers with num_turns 0 and zero tokens) and returns
// command.data.groups[].buckets[] {id, name, description, window,
// remaining_fraction, reset_time}. One source for the engine card, also before
// any chat ran.
import { execFile } from 'node:child_process'
import type { EngineCardDetails } from '../../shared/dashboard-engines'
import { antigravityProcess } from './antigravity-catalog'

type Quotas = NonNullable<EngineCardDetails['quotas']>

const USAGE_TTL_MS = 5 * 60_000
const FAILURE_TTL_MS = 30_000
let usage: { at: number; buckets: Quotas } | undefined
let failedAt = 0
let loading: Promise<{ at: number; buckets: Quotas }> | undefined

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '')

/** The buckets of agy's JSON answer; an unknown shape gives none. */
export function parseAgyUsage(stdout: string): Quotas {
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
                  label: text(bucket.name, 80),
                  description: [text(group.name, 80), text(bucket.description, 160) || text(bucket.window, 40)]
                    .filter(Boolean)
                    .join(' — '),
                  remaining: Math.round(Math.min(1, Math.max(0, bucket.remaining_fraction)) * 100),
                  limit: 100,
                  unit: '%',
                },
              ]
            : [],
        )
      : [],
  )
}

/** The last read, however old; undefined before the first one. */
export function lastAntigravityUsage(): { at: string; buckets: Quotas } | undefined {
  return usage && { at: new Date(usage.at).toISOString(), buckets: usage.buckets }
}

export function cachedAntigravityUsage(): boolean {
  return !!usage && Date.now() - usage.at < USAGE_TTL_MS
}

/** One read at a time, kept 5 minutes; within 30 s of a failure it fails at
 *  once unless `fresh` asks again. */
export function loadAntigravityUsage(fresh = false): Promise<{ at: string; buckets: Quotas }> {
  if (!fresh && cachedAntigravityUsage()) return Promise.resolve(lastAntigravityUsage()!)
  if (!fresh && !loading && Date.now() - failedAt < FAILURE_TTL_MS)
    return Promise.reject(new Error('Antigravity usage is unavailable'))
  loading ??= new Promise<{ at: number; buckets: Quotas }>((resolve, reject) => {
    const cli = antigravityProcess()
    execFile(
      cli.command,
      [...cli.prefix, '--output-format', 'json', '-p', '/usage'],
      { env: cli.env, timeout: 30_000, windowsHide: true, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        const buckets = parseAgyUsage(String(stdout))
        if (error || !buckets.length) {
          failedAt = Date.now()
          reject(new Error('Antigravity usage is unavailable'))
          return
        }
        failedAt = 0
        usage = { at: Date.now(), buckets }
        resolve(usage)
      },
    )
  }).finally(() => (loading = undefined))
  return loading.then(() => lastAntigravityUsage()!)
}

/** The account was signed out: its quotas are no longer this server's. */
export function forgetAntigravityUsage(): void {
  usage = undefined
}

export function resetAntigravityUsageForTests(): void {
  usage = undefined
  failedAt = 0
  loading = undefined
}
