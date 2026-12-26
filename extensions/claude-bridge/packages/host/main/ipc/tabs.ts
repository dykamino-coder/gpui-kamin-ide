import { ipcMain, type IpcMainInvokeEvent } from '@kaminide/host-compat'
import type { ConfigStore } from '../config/store'
import { saveTabsState, loadTabsState, type PersistedTab } from '../tabs-state-store'

export interface TabsIpcContext {
  configStore: ConfigStore
}

export function registerTabsIPC(ctx: TabsIpcContext): void {
  ipcMain.handle('tabs:save-state', async (_event: IpcMainInvokeEvent, tabs: PersistedTab[]) => {
    const token = ctx.configStore.get().token
    if (!token) return { ok: false }
    // The caller learns when the list did not reach disk.
    try { await saveTabsState(Array.isArray(tabs) ? tabs : [], token) }
    catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) } }
    return { ok: true }
  })

  ipcMain.handle('tabs:restore-state', () => {
    const token = ctx.configStore.get().token
    if (!token) return []
    return loadTabsState(token) ?? []
  })
}
