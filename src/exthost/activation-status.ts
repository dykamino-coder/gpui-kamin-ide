// H23 — an activation past its limit keeps running (VS Code does not stop it
// either), but it is no longer silent: the host's status bar, the channel the
// shell already shows for extensions, names the extension and counts the
// seconds until its activation settles.
import type { StatusBar } from "./api/status-bar.js"

const SECOND_MS = 1000
/** Left side, ahead of extension items: the host's own state. */
const LEFT = 1
const PRIORITY = Number.MAX_SAFE_INTEGER

/** Called once an activation passes its limit with the moment it started;
 *  returns the callback for when it finally settles. */
export type SlowActivationReport = (id: string, startedAt: number) => () => void

export function slowActivationStatus(statusBar: StatusBar, now: () => number = Date.now): SlowActivationReport {
  return (id, startedAt) => {
    const item = statusBar.createItem("workbench", LEFT, PRIORITY)
    const render = (): void => {
      const seconds = Math.floor((now() - startedAt) / SECOND_MS)
      item.text = `$(sync) Activating ${id} · ${String(seconds)}s`
      item.tooltip = `${id} is still activating (${String(seconds)}s). It keeps running; nothing was stopped.`
    }
    render()
    item.show()
    const timer = setInterval(render, SECOND_MS)
    return () => {
      clearInterval(timer)
      item.dispose()
    }
  }
}
