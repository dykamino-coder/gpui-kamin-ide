// The page's window, for the news of every monitor.
import type { BrowserWindow } from '@kaminide/host-compat'
import { emitPageEvent, type PageEventArgs, type PageEventChannel } from '@kamin/bridge-contracts/page-events'

let window: BrowserWindow | null = null

export function setMonitorsWindow(next: BrowserWindow | null): void {
  window = next
}

export function broadcast<C extends PageEventChannel>(channel: C, ...args: PageEventArgs<C>): void {
  if (window && !window.isDestroyed()) emitPageEvent(window.webContents, channel, ...args)
}
