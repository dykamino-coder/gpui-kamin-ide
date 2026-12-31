// The way of a saved hook review to the server. It takes as long as the files
// of every open project, so whoever saved the review does not wait for it.
import type { HookReviewUpload } from '@kamin/bridge-contracts/api-hooks'
import { forceSync, type ForceSyncContext } from './force-sync'
import { homeSyncSettings } from './home-sync'
import { announceHookReview, trackHookUpload } from './hook-approvals'
import { errorText } from '@kamin/bridge-contracts/error-text'

const uploads = new Map<string, Promise<HookReviewUpload>>()

type Reporter = (owner: string, result: HookReviewUpload) => void
let reporter: Reporter | undefined
export function reportProgramReviews(report: Reporter) {
  reporter = report
  return { dispose() { if (reporter === report) reporter = undefined } }
}

export function uploadReview(ctx: ForceSyncContext, owner: string, program = false): void {
  const attempt = upload(ctx, owner)
  uploads.set(owner, attempt)
  // Capture this decision's actual upload before another review replaces it.
  if (program) void attempt.then(result => reporter?.(owner, result),
    () => reporter?.(owner, { ok: false, error: 'Upload failed' }))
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
    return { ok: false, error: errorText(error) }
  }
}
