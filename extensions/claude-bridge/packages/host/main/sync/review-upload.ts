// The way of a saved hook review to the server. It takes as long as the files
// of every open project, so whoever saved the review does not wait for it.
import type { HookReviewUpload } from '@kamin/bridge-contracts/api-hooks'
import { forceSync, type ForceSyncContext } from './force-sync'
import { homeSyncSettings } from './home-sync'
import { announceHookReview, trackHookUpload } from './hook-approvals'

const uploads = new Map<string, Promise<HookReviewUpload>>()

export function uploadReview(ctx: ForceSyncContext, owner: string): void {
  uploads.set(owner, upload(ctx, owner))
}

/** How the upload of the owner's last review ended. */
export const reviewUploaded = async (owner: string): Promise<HookReviewUpload> => (await uploads.get(owner)) ?? { ok: true }

async function upload(ctx: ForceSyncContext, owner: string): Promise<HookReviewUpload> {
  const config = ctx.configStore.get()
  if (!config?.serverUrl || !config.token) return { ok: true }
  try {
    // A previous upload can predate the review. Refresh both user and project snapshots.
    const result = await trackHookUpload(forceSync(ctx))
    if (!result.ok) return { ok: false, error: result.error }
    announceHookReview(owner) // the server's compatibility report has them now
    const { enabled, off } = homeSyncSettings()
    return { ok: true, live: enabled && !off.includes('plugins') }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}
