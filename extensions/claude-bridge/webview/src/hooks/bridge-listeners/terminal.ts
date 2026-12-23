import { tabPromptReady, lastSendAt } from '../../signals/connection'
import {
  terminalRegistry,
  resetConsoleForReconnect,
  queueTerminalOutput,
  cancelTerminalOutput,
  setTerminalDocumentHidden,
  setTerminalDrawnReporter,
} from '../../signals/terminal-registry'
import { consolesHosted, holdColdOutput, restartColdOutput } from '../../signals/terminal-cold'
import { isClosedTab } from '../../signals/tab-connection-reconcile'
import { hookDrivenTabs, type Activity } from './activity'
import type { ListenerPage } from './page'

/** Console output, its end and its reset. */
export function listenToTerminal({ bridge, promptDebounceTimers }: ListenerPage, { cancelPrompt, forgetActivitySource }: Activity): () => void {
  // The server holds a chat's CLI until its console output is drawn: this
  // view reports what its consoles parsed, and stops counting while hidden.
  setTerminalDrawnReporter((tabId, mark) => bridge.reportTerminalDrawn?.(tabId, mark))

  const page = typeof document === 'undefined' ? undefined : document

  const onVisibility = () => setTerminalDocumentHidden(page?.visibilityState === 'hidden')

  onVisibility()

  page?.addEventListener('visibilitychange', onVisibility)

  // Batch PTY writes while ensuring hidden documents also advance the parser.
  const unsubOutput = bridge.onOutput((tabId: string, data: string, mark?: number) => {
    if (isClosedTab(tabId)) return
    const entry = terminalRegistry.get(tabId)
    if (entry) {
      if (entry.needsClear) {
        // A new PTY owns both buffers and input modes; discard the previous
        // parser state too (including a split sequence from the old process).
        entry.terminal.reset()
        entry.needsClear = false
        cancelTerminalOutput(entry)
      }
      queueTerminalOutput(tabId, entry, data, typeof mark === 'number' ? mark : undefined)
    } else if (consolesHosted()) {
      // No live terminal for this tab here: its output waits for the console.
      holdColdOutput(tabId, data, typeof mark === 'number' ? mark : undefined)
    }
    // Detect CLI prompt readiness (debounced, per-tab lastSendAt).
    // Skip entirely once the tab is hook-driven: the Stop hook owns
    // promptReady, and a prompt glyph appearing inside assistant output would
    // otherwise flip Stop→Send mid-turn (the classic false-positive race).
    if (hookDrivenTabs.has(tabId)) return
    const ANSI_RE = /\x1b\[[0-9;]*[a-zA-Z]|\x1b\][^\x07]*\x07/g
    const stripped = data.replace(ANSI_RE, '')
    if (stripped.includes('\u276F')) {
      const tabLastSend = lastSendAt.value.get(tabId) ?? 0
      if (Date.now() - tabLastSend < 2000) return
      cancelPrompt(tabId)
      promptDebounceTimers.current.set(tabId, setTimeout(() => {
        promptDebounceTimers.current.delete(tabId)
        const next = new Map(tabPromptReady.value)
        next.set(tabId, true)
        tabPromptReady.value = next
      }, 500))
    }
  })

  // PTY exit
  const unsubExit = bridge.onExit((tabId: string, code: number) => {
    if (isClosedTab(tabId)) return
    forgetActivitySource(tabId)
    const entry = terminalRegistry.get(tabId)
    if (entry) {
      entry.terminal.writeln('')
      entry.terminal.writeln(`\x1b[33mSession exited with code ${code}\x1b[0m`)
      entry.terminal.writeln(`\x1b[90mReconnecting...\x1b[0m`)
      entry.needsClear = true
    } else if (consolesHosted()) {
      restartColdOutput(tabId, `\r\n\x1b[33mSession exited with code ${code}\x1b[0m\r\n\x1b[90mReconnecting...\x1b[0m\r\n`)
    }
    const next = new Map(tabPromptReady.value)
    next.set(tabId, false)
    tabPromptReady.value = next
  })

  // Manual Reconnect — the server ended the old session and `--resume`s a
  // fresh PTY, so the console must drop the dead session's screen (deferred
  // wipe on the resumed session's first output + snapshot drop). Broadcast to
  // every iframe: the console terminal lives in the Console tool's iframe, a
  // DIFFERENT JS context from the chat where the Reconnect button lives, so an
  // in-webview call would never reach it (see resetConsoleForReconnect).
  const unsubConsoleReset = bridge.onConsoleReset((tabId: string) => {
    if (isClosedTab(tabId)) return
    resetConsoleForReconnect(tabId)
  })

  return () => {
    page?.removeEventListener('visibilitychange', onVisibility)
    setTerminalDrawnReporter(null)
    unsubOutput()
    unsubExit()
    unsubConsoleReset()
  }
}
