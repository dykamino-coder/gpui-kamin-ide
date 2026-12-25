import { ipcMain, type IpcMainInvokeEvent } from '@kaminide/host-compat'
import type { SourceId } from '@kamin/bridge-contracts/extension-source'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import { pluginStateChanged } from '../plugins/plugin-state'
import { listSource, takeFromSource } from '../sources/transfer'

export function registerSourcesIPC(): void {
  ipcMain.handle('sources:list', (_event: IpcMainInvokeEvent, source: SourceId) => listSource(source))
  ipcMain.handle('sources:take', async (event: IpcMainInvokeEvent, source: SourceId, keys: string[]) => {
    try {
      return await takeFromSource(source, keys, (progress) => emitPageEvent(event.sender, 'sources:progress', progress))
    } finally {
      pluginStateChanged('changed')
    }
  })
}
