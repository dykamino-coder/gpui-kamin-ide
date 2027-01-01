import type * as vscode from "vscode"
import type { BridgeHost } from "./bridge-host"
import { closeOwnedNotices, showOwnedNotice } from "@kamin/bridge-host/main/notifications/toast-window"

interface Panel {
  name: string
  notice: string
  visible: () => boolean
  reload: () => void
  warned?: boolean
}

/** A panel that refused its catch-up again and again is not fed snapshots
 *  forever: the user is told, and Reload starts its page over. */
export function watchStalledPanels(host: Pick<BridgeHost, 'setResyncStalledHandler' | 'setResyncRecoveredHandler' | 'isResyncStalled'>): WeakMap<vscode.Webview, Panel> {
  const panels = new WeakMap<vscode.Webview, Panel>()
  host.setResyncStalledHandler(async webview => {
    const panel = panels.get(webview)
    if (!panel?.visible() || panel.warned) return
    panel.warned = true
    try {
      const choice = await showOwnedNotice(panel.notice, 'warning', `The Bridge ${panel.name} panel is not responding.`, ['Reload'])
      if (choice === 'Reload' && panel.visible() && panels.get(webview) === panel && host.isResyncStalled(webview)) panel.reload()
    } catch (error) {
      console.warn('[bridge] panel recovery failed', error)
    } finally {
      panel.warned = false
    }
  })
  // It caught up by itself, as after the sleep of the computer: nothing to reload.
  host.setResyncRecoveredHandler(webview => {
    const panel = panels.get(webview)
    if (panel?.warned) closeOwnedNotices(panel.notice)
  })
  return panels
}
