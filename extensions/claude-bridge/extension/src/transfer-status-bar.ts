// A line in the status bar while things of another program are brought: that can
// take minutes, and no window has to stay open for it.
import * as vscode from 'vscode'
import type { SourceProgress } from '@kamin/bridge-contracts/extension-source'

const OPEN_COMMAND = 'claude-bridge.openSources'
const SOURCES_VIEW = 'claudeBridgeCzSources'
/** Left of the connectors: it is there for a short time. */
const PRIORITY = 60

export function transferStatusBar(): vscode.Disposable & { show: (at: SourceProgress) => void } {
  const command = vscode.commands.registerCommand(OPEN_COMMAND, () => {
    void vscode.commands.executeCommand(`${SOURCES_VIEW}.focus`)
  })
  let item: vscode.StatusBarItem | undefined
  let pending: ReturnType<typeof setTimeout> | undefined
  let latest: SourceProgress | undefined

  function clear(): void {
    clearTimeout(pending)
    pending = undefined
    latest = undefined
    item?.dispose()
    item = undefined
  }

  function display(): void {
    pending = undefined
    if (!latest) return
    const { done, total, name } = latest
    const first = !item
    if (!item) {
      item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, PRIORITY)
      item.command = OPEN_COMMAND
    }
    item.text = `$(cloud-download) Bringing your things: ${done} of ${total}`
    item.tooltip = name ? `Now: ${name}. Click to see it.` : 'Click to see it.'
    if (first) item.show()
  }

  return {
    show(at) {
      if (at.result || at.error) return clear()
      latest = at
      if (item) display()
      else pending ??= setTimeout(display, 400)
    },
    dispose() { clear(); command.dispose() },
  }
}
