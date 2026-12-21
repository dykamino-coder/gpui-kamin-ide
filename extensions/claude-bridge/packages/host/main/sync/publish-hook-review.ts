import { forceSync, type ForceSyncContext } from './force-sync'
import { homeSyncSettings } from './home-sync'

// Approved hooks appear in both the user and project snapshots. An upload
// that already started collecting files can predate the local review.
export async function publishHookReview(ctx: ForceSyncContext) {
  const cfg = ctx.configStore.get()
  if (!cfg?.serverUrl || !cfg.token) return { ok: true }
  try {
    const result = await forceSync(ctx)
    if (!result.ok) throw new Error(result.error ?? 'Hook sync failed')
    const { enabled, off } = homeSyncSettings()
    return { ok: true, restartRequired: enabled && !off.includes('plugins') }
  } catch (error) {
    return { ok: false, error: `Saved locally. ${error instanceof Error ? error.message : String(error)}` }
  }
}
