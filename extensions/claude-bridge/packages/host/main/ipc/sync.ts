import { ipcMain } from '@kaminide/host-compat'
import { readHomeSync } from '../sync/home-sync'
import { forceSync } from '../sync/force-sync'
import { bindHomeSync, homeSyncView, setHomeSync, type HomeSyncContext } from '../sync/home-sync-control'

export function registerSyncIPC(ctx: HomeSyncContext): void {
  bindHomeSync(ctx)
  ipcMain.handle('sync:force', () => forceSync(ctx))
  // Customize → Synced data: what the client uploads of ~/.kbridge.
  ipcMain.handle('home-sync:get', async () => {
    const settings = await readHomeSync()
    return homeSyncView(settings ? undefined : 'Could not read sync settings', settings)
  })
  ipcMain.handle('home-sync:set', (_event: unknown, patch: unknown) =>
    setHomeSync(patch && typeof patch === 'object' ? patch : {}))
}
