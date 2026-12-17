import { ipcMain } from '@kaminide/host-compat'
import { forceSync } from '@kamin/bridge-host/main/sync/force-sync'
import { bindHomeSync, homeSyncView, setHomeSync, type HomeSyncContext } from '@kamin/bridge-host/main/sync/home-sync-control'

export function registerSyncIPC(ctx: HomeSyncContext): void {
  bindHomeSync(ctx)
  ipcMain.handle('sync:force', () => forceSync(ctx))
  // Customize → Synced data: what the client uploads of ~/.claude.
  ipcMain.handle('home-sync:get', () => homeSyncView())
  ipcMain.handle('home-sync:set', (_event: unknown, patch: unknown) =>
    setHomeSync(patch && typeof patch === 'object' ? patch : {}))
}
