// The host keeps each chat's draft, as the browser workspace host does. In
// KaminIDE the chat panel's own document state dies with the panel, so a draft
// kept there was lost when the panel closed. Same channels, same store (CAS by
// revision, one file per chat) and the same client in the webview.
import { ipcMain } from '@kaminide/host-compat'
import { WorkspaceDrafts } from '../../../../workspace/src/draft-state'

export interface DraftsIpcContext {
  storageDir: () => string
  config: () => { serverUrl?: string; token?: string }
  /** Every view hears an accepted draft (workspace:draft:state). */
  published: (id: string, state: unknown) => void
  /** The chats that are open: a draft of any other is gone with its chat. */
  tabIds: () => string[]
}

/** Drafts are scoped to the profile's server and token, like the browser host's. */
const NATIVE_ROOT = 'kaminide-native'

export function registerDraftsIPC(ctx: DraftsIpcContext): { prune(): void } {
  let current: { key: string; drafts: WorkspaceDrafts } | undefined
  const drafts = (): WorkspaceDrafts => {
    const { serverUrl = '', token = '' } = ctx.config()
    const key = JSON.stringify([serverUrl, token])
    if (current?.key !== key) current = { key, drafts: new WorkspaceDrafts(ctx.storageDir(), NATIVE_ROOT, serverUrl, token) }
    return current.drafts
  }
  ipcMain.handle('workspace:draft:get', (_event: unknown, id: unknown) => drafts().get(String(id)))
  ipcMain.handle('workspace:draft:update', (_event: unknown, id: unknown, revision: unknown, value: unknown) => {
    const result = drafts().update(String(id), revision, value)
    if (result.accepted) ctx.published(String(id), result.state)
    return result
  })
  return {
    prune: () => {
      try {
        drafts().prune(ctx.tabIds())
      } catch (error) {
        console.warn('[bridge] Could not drop the drafts of closed chats', error)
      }
    },
  }
}
