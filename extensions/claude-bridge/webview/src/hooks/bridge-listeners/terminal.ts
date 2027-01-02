import { pauseStreamingForTab } from '../../signals/jsonl-streaming'
import { ConsoleContext } from './console-context'
import { tabs } from '../../signals/tabs'
import { engineInfo } from '../../signals/agent'
import { tabPromptReady, lastSendAt } from '../../signals/connection'
import { askHost } from '../../lib/page-shown'
import {
  terminalRegistry,
  resetConsoleForReconnect,
  queueTerminalOutput,
  cancelTerminalOutput,
  setTerminalDocumentHidden,
  setTerminalDrawnReporter,
} from '../../signals/terminal-registry'
import {
  askConsole, consolesHosted, holdColdOutput, noteConsolesMissed, noteConsoleWhole, restartColdOutput, setConsoleAsker,
} from '../../signals/terminal-cold'
import { consoleToCome } from '../../signals/console-drawn'
import { terminalSnapshots } from '../../signals/terminal-snapshots'
import { isClosedTab } from '../../signals/tab-connection-reconcile'
import { hookDrivenTabs, type Activity } from './activity'
import type { ListenerPage } from './page'

/** Console output of these chats (absent: of any chat) did not reach this page:
 *  the consoles it draws now are asked for, the others when they are shown. */
export function consolesMissed(tabIds?: string[]): void {
  noteConsolesMissed(tabIds)
  for (const tabId of tabIds ?? terminalRegistry.keys()) if (terminalRegistry.has(tabId)) askConsole(tabId)
}

/** RIS: the terminal starts over. */
const RESET = '\x1bc'

/** Console output, its end and its reset. */
export function listenToTerminal({ bridge, promptDebounceTimers }: ListenerPage, { cancelPrompt, forgetActivitySource }: Activity): () => void {
  // The server holds a chat's CLI until its console output is drawn: this
  // view reports what its consoles parsed, and stops counting while hidden.
  setTerminalDrawnReporter((tabId, mark) => askHost(() => bridge.reportTerminalDrawn?.(tabId, mark)))

  const page = typeof document === 'undefined' ? undefined : document

  const onVisibility = () => setTerminalDocumentHidden(page?.visibilityState === 'hidden')

  onVisibility()

  page?.addEventListener('visibilitychange', onVisibility)

  // A console mounted here asks for what its chat printed before: this page may
  // have started after it, or missed some of it.
  setConsoleAsker(tabId => askHost(() => bridge.attachConsole?.(tabId)))
  const unsubMissed = bridge.onOutputMissed?.(consolesMissed)
  const shell = globalThis as typeof globalThis & { __kaminAwaits?: typeof consoleToCome }
  shell.__kaminAwaits = consoleToCome

  // Batch PTY writes while ensuring hidden documents also advance the parser.
  const contexts = new Map<string, ConsoleContext>()
  const unsubOutput = bridge.onOutput((tabId: string, data: string, mark?: number, screen?: boolean) => {
    if (isClosedTab(tabId)) return
    const entry = terminalRegistry.get(tabId)
    if (screen || entry?.needsClear) contexts.delete(tabId)
    if (contexts.has(tabId) || data.includes('<')) {
      const filter = contexts.get(tabId) ?? new ConsoleContext()
      const log = engineInfo(tabs.peek().find(t => t.id === tabId)?.engine).consoleLogOnly
      // NUL is ignored by xterm but its parser still acknowledges the mark.
      data = filter.read(data, !!log) || '\x00'
      if (filter.incomplete) contexts.set(tabId, filter)
      else contexts.delete(tabId)
    }
    if (screen) {
      // The whole console: what this view holds of it is in there.
      terminalSnapshots.reset(tabId)
      if (!entry && consolesHosted()) restartColdOutput(tabId)
      if (entry || consolesHosted()) noteConsoleWhole(tabId)
    }
    if (entry) {
      const clear = screen || entry.needsClear
      if (clear) {
        entry.needsClear = false
        cancelTerminalOutput(entry)
      }
      // A new PTY, or the whole console again, owns both buffers and input modes.
      // The reset goes through the parser, behind a write xterm still holds, and
      // ends a split sequence of the old output.
      queueTerminalOutput(tabId, entry, clear ? RESET + data : data, typeof mark === 'number' ? mark : undefined)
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
    contexts.delete(tabId)
    pauseStreamingForTab(tabId)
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
    contexts.delete(tabId)
    resetConsoleForReconnect(tabId)
  })

  return () => {
    page?.removeEventListener('visibilitychange', onVisibility)
    setTerminalDrawnReporter(null)
    setConsoleAsker(null)
    delete shell.__kaminAwaits
    unsubMissed?.()
    unsubOutput()
    unsubExit()
    unsubConsoleReset()
  }
}
