import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from '@kaminide/host-compat'
import { reviewPublication } from '../plugins/operations'
import { listMarketplaces } from '../marketplace/list'
import { cloneMarketplace } from '../marketplace/clone'
import { refreshMarketplaceOnce, refreshAllMarketplaces } from '../marketplace/refresh'
import { setMarketplaceAuth } from '../marketplace/auth'
import { removeMarketplace } from '../marketplace/remove'
import { setMarketplaceAutoUpdate } from '../marketplace/autoupdate'

/** Get main window reference lazily — caller passes a getter because
 *  mainWindow may be recreated (e.g. after macOS dock re-open). */
export function registerMarketplaceIPC(getMainWindow: () => BrowserWindow | null, reloadPlugins: () => Promise<void>): () => void {
  ipcMain.handle('plugins:list-marketplaces', () => listMarketplaces())

  ipcMain.handle('plugins:add-marketplace', (
    _event: IpcMainInvokeEvent,
    name: string | null,
    rawInput: string,
    auth?: { username?: string; token?: string } | null,
  ) => {
    return cloneMarketplace({ name, rawInput, auth })
  })

  ipcMain.handle('plugins:set-marketplace-auth', async (
    _event: IpcMainInvokeEvent,
    name: string,
    auth: { username?: string; token?: string } | null,
  ) => {
    return setMarketplaceAuth(name, auth)
  })

  ipcMain.handle('plugins:remove-marketplace', async (_event: IpcMainInvokeEvent, name: string) => {
    if (await removeMarketplace(name)) await reloadPlugins()
  })

  ipcMain.handle('plugins:update-marketplace', async (_event: IpcMainInvokeEvent, name: string) => {
    let published = false
    const result = await refreshMarketplaceOnce(name, async publication => {
      published = true
      await reviewPublication(publication)
    })
    if (published) await reloadPlugins()
    return result
  })

  ipcMain.handle('plugins:refresh-all-marketplaces', async () => {
    // `ok` is false when even one marketplace failed. A constant `{ok:true}`
    // hid that failure (INC-2026-0041).
    return await refreshAllMarketplaces(getMainWindow() ?? undefined, reloadPlugins, reviewPublication)
  })

  ipcMain.handle('plugins:set-marketplace-autoupdate', (
    _event: IpcMainInvokeEvent,
    name: string,
    autoUpdate: boolean,
  ) => {
    return setMarketplaceAutoUpdate(name, autoUpdate)
  })

  // Kick off auto-refresh once per app launch, in the background. Delay a
  // bit so the window is up and the user isn't competing with a burst of
  // git requests at cold start. Matches CLI's at-session-start behaviour.
  const startupTimer = setTimeout(() => {
    refreshAllMarketplaces(getMainWindow() ?? undefined, reloadPlugins, reviewPublication).then(sweep => {
      // A `git pull` that fails resolves the promise, so the outer `catch` does
      // not see it. This leaves a trace of the run in the background too.
      for (const result of sweep.results) {
        if (!result.ok) console.warn(`[marketplaces] auto-refresh failed for "${result.name}": ${result.error ?? ''}`)
      }
    }).catch(err => {
      console.warn('[marketplaces] auto-refresh failed:', err instanceof Error ? err.message : err)
    })
  }, 8_000)
  return () => clearTimeout(startupTimer)
}
