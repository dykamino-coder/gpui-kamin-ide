import { ipcMain, type IpcMainInvokeEvent } from '@kaminide/host-compat'
import type { SourceId } from '@kamin/bridge-contracts/extension-source'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import { pluginStateChanged } from '../plugins/plugin-state'
import { inWords } from '../sources/failure'
import { giveUp, offerFrom, putOff } from '../sources/offer'
import { foundSources, listSource, takeFromSource } from '../sources/transfer'

/** `reload`: what was brought works at once, in the chats that are open too.
 *  `firstUse`: Bridge was not used on this computer before. */
export function registerSourcesIPC(reload: () => Promise<void>, firstUse = false): void {
  ipcMain.handle('sources:found', () => foundSources())
  ipcMain.handle('sources:list', (_event: IpcMainInvokeEvent, source: SourceId) => listSource(source))
  ipcMain.handle('sources:offer', (_event: IpcMainInvokeEvent, source: SourceId) => offerFrom(source, firstUse))
  ipcMain.handle('sources:put-off', (_event: IpcMainInvokeEvent, source: SourceId) => putOff(source))
  ipcMain.handle('sources:leave', async (_event: IpcMainInvokeEvent, source: SourceId, keys: string[]) => {
    try { await giveUp(source, keys) } catch (error) { throw inWords(error) }
    void reload()
  })
  ipcMain.handle('sources:take', async (event: IpcMainInvokeEvent, source: SourceId, keys: string[]) => {
    try {
      return await takeFromSource(source, keys, (progress) => emitPageEvent(event.sender, 'sources:progress', progress))
    } catch (error) {
      throw inWords(error)
    } finally {
      pluginStateChanged('changed')
      void reload()
    }
  })
}
