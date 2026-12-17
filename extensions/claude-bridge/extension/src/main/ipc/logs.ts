// IPC for the Customize → Logs panel (vendored from electron/main/ipc/logs.ts).
// The Electron original re-synced the broadcast window every 3s because macOS
// dock re-open could recreate it; the kamin sink is a stable fan-out object,
// so capture lasts for the host lifetime.

import { ipcMain, type BrowserWindow } from '@kaminide/host-compat'
import { getLogs, clearLogs, installConsoleCapture } from '@kamin/bridge-host/main/error-log'

export function registerLogsIPC(win: BrowserWindow): () => void {
  ipcMain.handle('logs:list', () => getLogs())
  ipcMain.handle('logs:clear', () => { clearLogs(); return { ok: true } })
  return installConsoleCapture(win)
}
