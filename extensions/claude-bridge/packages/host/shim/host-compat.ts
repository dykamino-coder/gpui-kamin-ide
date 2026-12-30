// KaminIDE host-compatibility facade for the VSIX bridge.
//
// The legacy standalone client used Electron-shaped IPC. Current source imports
// this module as `@kaminide/host-compat`; it implements only the small facade
// required by the ported handlers over the VSIX webview postMessage bridge.
import { EventEmitter } from "node:events"
import * as os from "node:os"
import * as vscode from "vscode"
import { humanWindow } from '../human-window'
import { bridgeStatePath } from "../main/bridge-state"

export interface WebContents {
  send(channel: string, ...args: unknown[]): void
}
export interface BrowserWindow {
  webContents: WebContents
  isDestroyed(): boolean
}
/** `view`: the webview the message came from, when the host knows it. */
/** `view`: the page that sent it; `to`: a sender to that page alone, in order. */
export type IpcMainEvent = { sender: WebContents; view?: unknown; to?: (channel: string, ...args: unknown[]) => void }
export type IpcMainInvokeEvent = { sender: WebContents }

// Runtime side of `BrowserWindow` (value + type share the name). The vendored
// plugins handler calls `BrowserWindow.getAllWindows()` to broadcast a
// plugin-hook-approval event; BridgeHost registers its sink via
// registerShimWindow so that call resolves to the live webview fan-out.
const _windows: BrowserWindow[] = []
export function registerShimWindow(win: BrowserWindow): void {
  if (!_windows.includes(win)) _windows.push(win)
}
export function unregisterShimWindow(win: BrowserWindow): void {
  const index = _windows.indexOf(win)
  if (index >= 0) _windows.splice(index, 1)
}
export const BrowserWindow = {
  getAllWindows(): BrowserWindow[] { return _windows },
}

type Handler = (event: IpcMainInvokeEvent, ...args: any[]) => unknown

class IpcMainShim extends EventEmitter {
  private handlers = new Map<string, Handler>()

  handle(channel: string, fn: Handler): void {
    this.handlers.set(channel, fn)
  }
  handleOnce(channel: string, fn: Handler): void {
    this.handlers.set(channel, (e, ...a) => {
      this.handlers.delete(channel)
      return fn(e, ...a)
    })
  }
  removeHandler(channel: string): void {
    this.handlers.delete(channel)
  }
  hasHandler(channel: string): boolean {
    return this.handlers.has(channel)
  }
  /** Invoke a registered `handle()` channel — used by the bridge router for
   *  webview `invoke()` calls. */
  async invokeHandler(channel: string, event: IpcMainInvokeEvent, ...args: any[]): Promise<unknown> {
    const fn = this.handlers.get(channel)
    if (!fn) throw new Error(`No ipc handler registered for "${channel}"`)
    return await fn(event, ...args)
  }
}

export const ipcMain = new IpcMainShim()
// Many handlers register on the singleton; lift the default 10-listener cap.
ipcMain.setMaxListeners(0)

// Shell helpers used by the skills handlers. In an IDE the right "open" for a
// text file is the editor itself; what it cannot show goes to its own program.
// Both reject with the reason.
export const shell = {
  async trashItem(p: string, recursive: boolean): Promise<void> {
    await vscode.workspace.fs.delete(vscode.Uri.file(p), { recursive, useTrash: true })
  },
  async openPath(p: string): Promise<void> {
    try { await vscode.window.showTextDocument(vscode.Uri.file(p)) }
    catch (error) { if (await vscode.env.openExternal(vscode.Uri.file(p)) === false) throw error }
  },
  async showItemInFolder(p: string): Promise<void> {
    await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(p))
  },
}

// Minimal `app` — userData follows the embedding host's profile storage.
export const app = {
  getPath(name: string): string {
    if (name === "userData") return bridgeStatePath()
    if (name === "home") return os.homedir()
    if (name === "temp") return os.tmpdir()
    return os.homedir()
  },
}

// Minimal `safeStorage` — only reached in the oauth-store legacy migration
// path, gated on isEncryptionAvailable(). Reporting false skips the encrypted
// legacy blob (current tokens live in Bridge's credentials.json, 0600), so encrypt/decrypt are never actually called.
export const safeStorage = {
  isEncryptionAvailable(): boolean { return false },
  encryptString(s: string): Buffer { return Buffer.from(s, "utf8") },
  decryptString(b: Buffer): string { return b.toString("utf8") },
}

// Save-file dialog used by the ported `jsonl:download` handler. Mapped to the
// host's native save dialog.
export const dialog = {
  async showSaveDialog(
    _win: BrowserWindow | null,
    opts: { defaultPath?: string; filters?: Array<{ name: string; extensions: string[] }> },
  ): Promise<{ canceled: boolean; filePath?: string }> {
    const uri = await humanWindow.showSaveDialog({
      defaultUri: opts.defaultPath ? vscode.Uri.file(opts.defaultPath) : undefined,
      filters: opts.filters
        ? Object.fromEntries(opts.filters.map((f) => [f.name, f.extensions]))
        : undefined,
    })
    return { canceled: !uri, filePath: uri?.fsPath }
  },
  // Open dialog used by `plugins:install-local` (folder picker). Maps to the
  // host's native open dialog; canFolders/canFiles derived from `properties`.
  async showOpenDialog(
    opts: { properties?: string[]; title?: string; defaultPath?: string },
  ): Promise<{ canceled: boolean; filePaths: string[] }> {
    const props = opts.properties ?? []
    const uris = await humanWindow.showOpenDialog({
      canSelectFolders: props.includes("openDirectory"),
      canSelectFiles: props.includes("openFile") || !props.includes("openDirectory"),
      canSelectMany: props.includes("multiSelections"),
      title: opts.title,
      defaultUri: opts.defaultPath ? vscode.Uri.file(opts.defaultPath) : undefined,
    })
    return { canceled: !uris || uris.length === 0, filePaths: (uris ?? []).map((u) => u.fsPath) }
  },
}
