import crypto from 'node:crypto'
import { BridgeHttp, bridgeHttpBase } from '@kamin/bridge-client/http'
import { PublicationBudget } from './publication-budget'
import { tokenHash } from '../../sync-namespace'
import type { SyncUserData, SyncProjectData } from '@kamin/bridge-contracts/sync-types'
import { readHomeSync, withoutDisabled } from './home-sync'
import { pluginStateChanged } from '../plugins/plugin-state'
import { explainHomeSyncOnce, reportSyncFailure, reportSyncWarning } from './home-sync-notices'

export interface SyncResult {
  ok: boolean
  skipped?: boolean
  error?: string
  /** Safe to show in the composer. No paths, tokens or raw response bodies. */
  advice?: string
}

interface SyncTarget {
  /** The token's sync URL: the key of its notices and uploads. */
  base: string
  token: string
  origin: string
  tokenId: string
}

export function syncTarget(serverUrl: string, token: string): SyncTarget {
  const origin = serverUrl.replace(/^ws(s?):\/\//, 'http$1://')
  const tokenId = tokenHash(token)
  return { base: `${origin}/api/sync/${tokenId}`, token, origin, tokenId }
}

/** Small control calls have a deadline. Uploads time out only after a quiet
 *  interval, including time to validate and store the last bytes. */
function syncCall(target: SyncTarget, route: 'sync.user' | 'sync.project' | 'sync.published' | 'sync.remove', body?: string) {
  const snapshot = route === 'sync.user' || route === 'sync.project'
  const http = new BridgeHttp(bridgeHttpBase(target.origin), undefined, {
    timeoutMs: snapshot ? 30_000 : 10_000,
    ...(snapshot && body && body.length >= ASK_FROM_CHARS ? { encodeUpload: (text: string) => Buffer.from(text) } : {}),
    pinned: true,
  })
  return http.call(route, {
    params: { tokenId: target.tokenId },
    headers: { Authorization: `Bearer ${target.token}` },
    ...(body !== undefined ? { body } : {}),
  })
}

/** From this size on it pays to ask first: one plugin can bring megabytes. */
const ASK_FROM_CHARS = 64 * 1024

/** Whether the server holds exactly this upload; undefined from a server that
 *  does not know the question or could not answer it. */
async function alreadyPublished(target: SyncTarget, body: string, projectPath: string | undefined): Promise<boolean | undefined> {
  const digest = crypto.createHash('sha256').update(body).digest('hex')
  try {
    const answer = await syncCall(target, 'sync.published', JSON.stringify({ digest, projectPath }))
    const ok = answer.ok ? (answer.data as { ok?: unknown } | null)?.ok : undefined
    return typeof ok === 'boolean' ? ok : undefined
  } catch {
    return undefined
  }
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
 * only after the previous upload settles, even if that upload failed. The
 * user's choice (home-sync.ts) is read when the files are collected: off sends
 * no files and keeps the server without a copy (the user scope removes it, so a
 * removal that failed earlier is retried before a chat starts), and a category
 * that is off is left out. */
export function publishSync(
  target: SyncTarget,
  request: { force?: boolean } & (
    | { projectPath?: undefined; collect: (budget: PublicationBudget) => Promise<SyncUserData> }
    | { projectPath: string; collect: (budget: PublicationBudget, everything: boolean) => Promise<SyncProjectData> }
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
    const current = readHomeSync()
    const settings = current instanceof Promise ? await current : current
    const unavailable = () => ({ ok: false as const, error: 'Could not read sync settings' })
    if (!settings) return unavailable()
    if (!settings.enabled) return kept(target, user, key, now)

    // If this update fails, an older success must not suppress the retry.
    published.delete(key)
    explainHomeSyncOnce(target.base, settings)
    const gather = async (everything = false) => {
      const budget = new PublicationBudget()
      const collected = await collect(budget, everything)
      const choice = readHomeSync() // it may have changed while collecting
      const latest = choice instanceof Promise ? await choice : choice
      if (!latest) return null
      return latest.enabled ? { budget, data: withoutDisabled(collected, latest.off) } : undefined
    }
    let ready = await gather()
    if (ready === null) return unavailable()
    if (!ready) return kept(target, user, key, now)
    const scope = user ? 'User' : 'Project'
    try {
      let body = ready.budget.serialize(ready.data)
      const refers = 'userPlugins' in ready.data
      const there = refers || body.length >= ASK_FROM_CHARS ? await alreadyPublished(target, body, projectPath) : false
      if (refers && there === undefined) {
        ready = await gather(true)
        if (ready === null) return unavailable()
        if (!ready) return kept(target, user, key, now)
        body = ready.budget.serialize(ready.data)
      }
      const resp = there ? undefined : await syncCall(target, user ? 'sync.user' : 'sync.project', body)
      if (resp && !resp.ok) {
        const detail = typeof resp.data === 'string' ? resp.data : JSON.stringify(resp.data)
        return failure(target, `${scope} sync failed: ${resp.status} ${detail}`, resp.status)
      }
      const { omitted } = ready.budget
      if (omitted.length) {
        const names = omitted.slice(0, 3).join(', ') + (omitted.length > 3 ? '…' : '')
        reportSyncWarning(`Workspace synced without ${names}. Reduce these skills to fit the upload limit.`)
      }
      published.set(key, performance.now())
      pluginStateChanged('uploaded')
      return { ok: true }
    } catch (err) {
      return failure(target, `${scope} sync error: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  if (force) queued.add(key)
  const pending = previous ? previous.then(upload, upload) : force ? Promise.resolve().then(upload) : upload()
  inFlight.set(key, pending)
  return pending.finally(() => {
    if (inFlight.get(key) === pending) inFlight.delete(key)
  })
}

/** Sync is off: the server keeps no copy. The user scope removes the token's
 *  snapshots (all its projects included) and the server records the choice. */
async function kept(target: SyncTarget, user: boolean, key: string, now: number): Promise<SyncResult> {
  if (!user) return { ok: true, skipped: true }
  const error = await removeSnapshots(target)
  if (error) return failure(target, error)
  published.set(key, now)
  return { ok: true, skipped: true }
}

/** Removes the server's copy of the token's uploads; the error text on failure. */
export async function removeSnapshots(target: SyncTarget): Promise<string | undefined> {
  try {
    const response = await syncCall(target, 'sync.remove')
    if (response.ok) pluginStateChanged('uploaded')
    return response.ok ? undefined : `the server did not remove its copy: ${response.status}`
  } catch (error) {
    return `the server did not remove its copy: ${error instanceof Error ? error.message : String(error)}`
  }
}

/** Settles once every upload already on its way has finished. */
export async function uploadsSettled(): Promise<void> {
  await Promise.allSettled([...inFlight.values()])
}

function failure(target: SyncTarget, error: string, status?: number): SyncResult {
  console.log(`[sync] ${error}`)
  reportSyncFailure(target.base, error)
  if (status === 413 || error.includes('exceeds server limits')) {
    return { ok: false, error, advice: 'Workspace upload is too large. Reduce the files in Customize → Synced data.' }
  }
  if (status === 401 || status === 403) {
    return { ok: false, error, advice: 'Bridge refused the upload. Check the connection token and its permissions.' }
  }
  if (status && status >= 400 && status < 500) {
    return { ok: false, error, advice: `Bridge refused the workspace (HTTP ${status}). Check synced files and server settings.` }
  }
  return { ok: false, error }
}
