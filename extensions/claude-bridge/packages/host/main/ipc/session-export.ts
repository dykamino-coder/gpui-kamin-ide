import fs from 'fs'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import { ipcMain, type IpcMainInvokeEvent } from '@kaminide/host-compat'
import { exportTranscripts } from '../export-transcripts'
import type { SessionsIpcContext } from './sessions'

/** Transcripts and diagnostics saved to files the person picks. */
export function registerSessionExportIpc(ctx: Pick<SessionsIpcContext, 'getTabManager' | 'configStore' | 'getMainWindow'>): void {
  const tm = ctx.getTabManager
  // ─── JSONL Download ─────────────────────────────────────
  ipcMain.handle('jsonl:download', async (_event: IpcMainInvokeEvent, tabId: string, agentId?: string) => {
    const conn = tm()?.getConnection(tabId)
    if (!conn) return { success: false, error: 'No connection' }

    // ASK WHERE FIRST, fetch second: a big session is megabytes over the WS and
    // seconds with no save window in sight, all wasted if the user then
    // cancels. The server names the file `basename(jsonlPath)` =
    // `<conversationId>.jsonl`, which we already know locally, so the dialog
    // needs nothing from it.
    const { dialog } = await import('@kaminide/host-compat')
    const win = ctx.getMainWindow()
    if (!win) return { success: false, error: 'No main window' }
    const convId = conn.getConversationId()
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      defaultPath:
        agentId && /^[a-zA-Z0-9_-]{1,128}$/.test(agentId)
          ? `${agentId}.jsonl`
          : convId
            ? `${convId}.jsonl`
            : 'session.jsonl',
      filters: [{ name: 'JSONL', extensions: ['jsonl'] }],
    })
    if (canceled || !filePath) return { success: false, error: 'Cancelled' }

    const result = await conn.requestJsonlDownload(filePath, agentId)
    if (result.error) return { success: false, error: result.error }
    return { success: true, filePath }
  })

  ipcMain.handle('jsonl:download-all', async () => {
    const cfg = ctx.configStore.get()
    if (!cfg.token) return { success: false, error: 'No token configured' }
    const { dialog } = await import('@kaminide/host-compat')
    const win = ctx.getMainWindow()
    if (!win) return { success: false, error: 'No main window' }
    const picked = await dialog.showOpenDialog({
      title: 'Choose a folder for the exported session logs',
      properties: ['openDirectory', 'createDirectory'],
    })
    if (picked.canceled || !picked.filePaths[0]) return { success: false, error: 'Cancelled' }
    return exportTranscripts(cfg.serverUrl, cfg.token, picked.filePaths[0],
      progress => emitPageEvent(win.webContents, 'jsonl:download-all-progress', progress))
  })

  // ─── Session diagnostic → file ──────────────────────────
  // The webview collects the dump (it owns the chat store) and hands it here to
  // land on disk. Not the clipboard: a big session's dump is megabytes of JSON,
  // awkward to paste, easy to truncate, and gone the moment anything else is
  // copied.
  ipcMain.handle('diag:save', async (_event: IpcMainInvokeEvent, fileName: string, content: string) => {
    const { dialog } = await import('@kaminide/host-compat')
    const win = ctx.getMainWindow()
    if (!win) return { success: false, error: 'No main window' }
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      defaultPath: fileName,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    })
    if (canceled || !filePath) return { success: false, error: 'Cancelled' }
    await fs.promises.writeFile(filePath, content, 'utf-8')
    return { success: true, filePath }
  })
}
