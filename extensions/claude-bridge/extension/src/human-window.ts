import * as vscode from 'vscode'
import { invokeHumanWait } from '@kamin/bridge-host/human-interaction'

// Dialog call sites use this facade, so their IPC channel is irrelevant.
// Browser dialogs report the actual human response before subsequent I/O.
export const humanWindow: typeof vscode.window = new Proxy({} as typeof vscode.window, {
  get(_target, key) {
    const value = Reflect.get(vscode.window, key)
    if (typeof value !== 'function') return value
    if (Reflect.get(vscode.window, Symbol.for('bridge.humanWaitManaged'))) return value.bind(vscode.window)
    return async (...args: unknown[]) => {
      const notify = invokeHumanWait()
      notify(true)
      try { return await value.apply(vscode.window, args) }
      finally { notify(false) }
    }
  },
})
