import { PublicationBudget } from './publication-budget'
import { tokenHash } from '../../../../server/src/shared/sync-namespace'
import type { SyncUserData, SyncProjectData } from '../../shared/sync-types'

export interface SyncResult {
  ok: boolean
  skipped?: boolean
  error?: string
}

interface SyncTarget {
  base: string
  token: string
}

export function syncTarget(serverUrl: string, token: string): SyncTarget {
  const http = serverUrl.replace(/^ws(s?):\/\//, 'http$1://')
  return { base: `${http}/api/sync/${tokenHash(token)}`, token }
}

const DEBOUNCE_MS = 60_000
const published = new Map<string, number>()
const inFlight = new Map<string, Promise<SyncResult>>()
// A single trailing refresh per scope. Mark it active before collecting
// files, so a refresh arriving after collection begins queues fresh work.
const queued = new Set<string>()
let sweepAt = 0

export function resetSyncTimers(): void {
  published.clear()
  sweepAt = 0
}

/** Ordinary callers join the newest upload. A forced refresh collects files
 * only after the previous upload settles, even if that upload failed. */
export function publishSync(
  target: SyncTarget,
  request: { force?: boolean } & (
    | { projectPath?: undefined; collect: (budget: PublicationBudget) => Promise<SyncUserData> }
    | { projectPath: string; collect: (budget: PublicationBudget) => Promise<SyncProjectData> }
  ),
): Promise<SyncResult> {
  const { collect, projectPath, force } = request
  const user = projectPath === undefined
  const url = target.base + (user ? '/user' : '/project')
  const key = user ? url : `${url}\0${projectPath}`
  const previous = inFlight.get(key)
  if (previous && (!force || queued.has(key))) return previous
  const upload = async (): Promise<SyncResult> => {
    queued.delete(key)
    const now = performance.now()
    // Bound old project paths to two debounce windows during continuous use.
    if (now >= sweepAt) {
      for (const [id, time] of published) if (now - time >= DEBOUNCE_MS) published.delete(id)
      sweepAt = now + DEBOUNCE_MS
    }
    const last = published.get(key)
    if (!force && last !== undefined && now - last < DEBOUNCE_MS) return { ok: true, skipped: true }

    // If this update fails, an older success must not suppress the retry.
    published.delete(key)
    const budget = new PublicationBudget()
    const data = await collect(budget)
    const scope = user ? 'User' : 'Project'
    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${target.token}` },
        body: budget.serialize(data),
        signal: AbortSignal.timeout(10_000),
      })
      if (!resp.ok) return failure(`${scope} sync failed: ${resp.status} ${await resp.text()}`)
      published.set(key, now)
      return { ok: true }
    } catch (err) {
      return failure(`${scope} sync error: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  if (force) queued.add(key)
  const pending = previous ? previous.then(upload, upload) : force ? Promise.resolve().then(upload) : upload()
  inFlight.set(key, pending)
  return pending.finally(() => {
    if (inFlight.get(key) === pending) inFlight.delete(key)
  })
}

function failure(error: string): SyncResult {
  console.log(`[sync] ${error}`)
  return { ok: false, error }
}
