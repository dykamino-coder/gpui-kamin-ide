import { BrowserWindow } from '@kaminide/host-compat'

/** Every page of this host. Chat and Customize can belong to different BridgeHost
 *  sinks: registration order must not decide which of them receives an event. */
export const livePages = () => BrowserWindow.getAllWindows().filter(win => !win.isDestroyed()).map(win => win.webContents)