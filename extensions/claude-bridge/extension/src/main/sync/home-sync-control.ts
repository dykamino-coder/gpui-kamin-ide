// Changing the home-folder upload (Customize → Synced data). Turning it off
// stops every upload path at once and asks the server to remove everything it keeps of this token's uploads
// (`DELETE /api/sync/<token hash>`), so new chats start without the earlier
// copy. Turning it on, or changing the categories, uploads at once with the
// new choice, which replaces the server's copy.
import type { ConnectionConfig } from '../../shared/types'
import { forceSync, type ForceSyncContext } from './force-sync'
import {
  bindHomeSyncStore, fileHomeSyncStore, HOME_SYNC_CATEGORIES, homeSyncSettings, saveHomeSyncSettings,
  type HomeSyncCategory, type HomeSyncStore,
} from './home-sync'
import { reportSyncFailure, serverHost, setHomeSyncBound } from './home-sync-notices'
import { resetSyncTimers, syncTarget, uploadsSettled } from './sync-publication'

export interface HomeSyncContext extends ForceSyncContext {
  /** Where the choice is kept: given, or a file in the client's storage. */
  settings?: HomeSyncStore
  storageDir?: string
  /** Tell the user about the upload: only where it leaves the user's own
   *  machine (KaminIDE), not from a workspace container to its own server. */
  notices?: boolean
}

export interface HomeSyncView {
  enabled: boolean
  off: HomeSyncCategory[]
  categories: ReadonlyArray<{ id: HomeSyncCategory; label: string }>
  /** The server the files go to. */
  server: string
  /** Why the last change was not completed. */
  error?: string
}

let context: HomeSyncContext | null = null

export function bindHomeSync(ctx: HomeSyncContext | null): void {
  context = ctx
  bindHomeSyncStore(ctx?.settings ?? (ctx?.storageDir ? fileHomeSyncStore(ctx.storageDir) : null))
  setHomeSyncBound(ctx !== null && ctx.notices !== false)
}

export function homeSyncView(error?: string): HomeSyncView {
  const { enabled, off } = homeSyncSettings()
  const config = context?.configStore.get()
  return {
    enabled, off, categories: HOME_SYNC_CATEGORIES,
    server: config?.serverUrl ? serverHost(config.serverUrl) : '',
    ...(error ? { error } : {}),
  }
}

/** Removes the server's copy of this token's uploads; the error text on failure. */
export async function removeServerCopy(config: ConnectionConfig | null | undefined): Promise<string | undefined> {
  if (!config?.serverUrl || !config.token) return undefined
  try {
    const response = await fetch(syncTarget(config.serverUrl, config.token).base, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${config.token}` },
      signal: AbortSignal.timeout(10_000),
    })
    if (response.ok) return undefined
    return `the server did not remove its copy: ${response.status}`
  } catch (error) {
    return `the server did not remove its copy: ${error instanceof Error ? error.message : String(error)}`
  }
}

export async function setHomeSync(patch: { enabled?: unknown; off?: unknown }): Promise<HomeSyncView> {
  const before = homeSyncSettings()
  const ids = new Set<string>(HOME_SYNC_CATEGORIES.map(category => category.id))
  const off = Array.isArray(patch.off)
    ? [...new Set(patch.off.filter((id): id is HomeSyncCategory => ids.has(id as string)))]
    : before.off
  const enabled = typeof patch.enabled === 'boolean' ? patch.enabled : before.enabled
  saveHomeSyncSettings({ ...before, enabled, off, noticeShown: true })
  resetSyncTimers()
  if (!context) return homeSyncView()
  const config = context.configStore.get()
  let error: string | undefined
  if (!enabled) {
    // An upload already sent must not land after the removal.
    if (before.enabled) error = await uploadsSettled().then(() => removeServerCopy(config))
  } else if (config?.serverUrl && config.token) {
    const result = await forceSync(context)
    if (!result.ok) error = result.error
  }
  if (error && config?.serverUrl) reportSyncFailure(config.serverUrl, error)
  return homeSyncView(error)
}
