import type { Terminal } from '@xterm/xterm'
import type { FitAddon } from '@xterm/addon-fit'
import { terminalSnapshots } from './terminal-snapshots'

export interface TerminalEntry {
  terminal: Terminal
  fitAddon: FitAddon
  needsClear: boolean
  /** Pending output chunks waiting to be flushed in a single xterm.write(). */
  pendingOutput: string[]
  /** Active rAF handle (if any) for the scheduled flush. */
  rafHandle: number | null
  flushTimer: ReturnType<typeof setTimeout> | null
}

/** Global registry: tabId → terminal entry. Used by bridge.onOutput routing in App.tsx */
export const terminalRegistry = new Map<string, TerminalEntry>()

/** A pending batch belongs to this terminal instance, never a replacement. */
export function cancelTerminalOutput(entry: TerminalEntry): void {
  if (entry.rafHandle !== null) cancelAnimationFrame(entry.rafHandle)
  if (entry.flushTimer !== null) clearTimeout(entry.flushTimer)
  entry.rafHandle = null
  entry.flushTimer = null
  entry.pendingOutput.length = 0
}

export function queueTerminalOutput(tabId: string, entry: TerminalEntry, data: string): void {
  entry.pendingOutput.push(data)
  if (entry.rafHandle !== null) return
  const flush = () => {
    if (terminalRegistry.get(tabId) !== entry || entry.rafHandle !== frame) return
    const joined = entry.pendingOutput.join('')
    cancelTerminalOutput(entry)
    // xterm retains incomplete escape sequences across writes.
    if (joined) entry.terminal.write(joined)
  }
  const frame = requestAnimationFrame(flush)
  entry.rafHandle = frame
  // Hidden documents pause animation frames. PTY delivery must still advance
  // the parser, connection indicator and snapshot independently of painting.
  entry.flushTimer = setTimeout(flush, 100)
}

/** Prepare a tab's console to be REPLACED by a freshly-resumed PTY (the manual
 *  Reconnect button ends the server session and `--resume`s a brand-new CLI
 *  process — the same operation as a model/effort restart, which clears via
 *  `needsClear`). Without this the resumed session's redraw layered on top of the
 *  dead session's screen, so the console showed stale content that "never
 *  changed" on reconnect. We DEFER the wipe to the resumed PTY's first output
 *  (so the old screen stays visible until the new one actually streams, matching
 *  onSessionRestarted) AND drop the document-local snapshot so a remount in the
 *  reconnect window can't restore the dead session's buffer. */
export function resetConsoleForReconnect(tabId: string): void {
  const entry = terminalRegistry.get(tabId)
  if (entry) {
    entry.needsClear = true
    cancelTerminalOutput(entry)
  }
  terminalSnapshots.reset(tabId)
}
