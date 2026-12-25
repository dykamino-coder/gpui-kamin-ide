import { ipcMain, type IpcMainInvokeEvent } from '@kaminide/host-compat'
import type { SourceId } from '@kamin/bridge-contracts/extension-source'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import { pluginStateChanged } from '../plugins/plugin-state'
import { giveUp, offerFrom, putOff } from '../sources/offer'
import { listSource, takeFromSource } from '../sources/transfer'

/** `reload`: what was brought works at once, in the chats that are open too. */
export function registerSourcesIPC(reload: () => Promise<void>): void {
  ipcMain.handle('sources:list', (_event: IpcMainInvokeEvent, source: SourceId) => listSource(source))
  ipcMain.handle('sources:offer', (_event: IpcMainInvokeEvent, source: SourceId) => offerFrom(source))
  ipcMain.handle('sources:put-off', (_event: IpcMainInvokeEvent, source: SourceId) => putOff(source))
  ipcMain.handle('sources:leave', (_event: IpcMainInvokeEvent, source: SourceId, keys: string[]) => {
    giveUp(source, keys)
    void reload()
  })
  ipcMain.handle('sources:take', async (event: IpcMainInvokeEvent, source: SourceId, keys: string[]) => {
    try {
      return await takeFromSource(source, keys, (progress) => emitPageEvent(event.sender, 'sources:progress', progress))
    } finally {
      pluginStateChanged('changed')
      void reload()
    }
  })
}
