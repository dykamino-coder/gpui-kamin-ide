// What the pages that draw a chat's console tell the host.
import { ipcMain, type IpcMainEvent } from '@kaminide/host-compat'
import type { TabManager } from '../tab-manager'

export function registerConsoleIpc(tabs: () => TabManager | null): void {
  ipcMain.on('pty-visible', (event: IpcMainEvent, tabId: unknown, visible: unknown) => {
    if (event.view && typeof tabId === 'string' && typeof visible === 'boolean')
      tabs()?.getConnection(tabId)?.console.show(event.view, visible)
  })

  // A view's console has drawn the tab's output up to a mark (null: it no
  // longer draws it). The server holds the CLI for the slowest view.
  ipcMain.on('pty-drawn', (event: IpcMainEvent, tabId: unknown, mark: unknown) => {
    if (typeof tabId === 'string') tabs()?.getConnection(tabId)?.terminalDrawn(event.view ?? event.sender, mark)
  })

  // A view starts to draw the tab's console and lacks what it printed before.
  ipcMain.on('pty-attach', (event: IpcMainEvent, tabId: unknown) => {
    const { to } = event
    if (typeof tabId === 'string' && to) tabs()?.getConnection(tabId)?.console.attach((...frame) => to('pty-output', ...frame))
  })
}