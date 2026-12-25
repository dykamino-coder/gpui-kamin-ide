// What the person is told after a saved hook review.
import type { HookReviewUpload } from '@kamin/bridge-contracts/api-hooks'
import { showToast } from '../../../signals/toasts'

export const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error)

/** The answer is saved already: says when the chats have it, or why they do not. */
export async function tellUploaded(upload: Promise<HookReviewUpload>, name: string, allowed: number): Promise<void> {
  const { ok, live, error } = await upload.catch((failure): HookReviewUpload => ({ ok: false, error: errorText(failure) }))
  if (!ok) {
    showToast({ type: 'error', title: name, message: `Your answer is saved, but the server did not get it: ${error}. Bridge sends it again when you open a chat.` })
  } else if (live) {
    showToast({
      type: 'info',
      title: `${name}: ${allowed ? 'hooks allowed' : 'no hooks allowed'}`,
      message: allowed ? 'Open chats start using them within a second, a busy Antigravity chat after its turn.' : 'They do not run in any chat.',
    })
  }
}
