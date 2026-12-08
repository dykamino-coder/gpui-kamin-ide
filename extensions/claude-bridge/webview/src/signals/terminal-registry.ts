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
  /** Characters waiting in `pendingOutput`. */
  pendingBytes: number
  /** A write was handed to xterm and its parse callback has not come yet. */
  writing: boolean
  /** Names the write in flight; a callback of a cancelled write is ignored. */
  writeId: number
  /** Characters dropped because the console fell too far behind. */
  skipped: number
}

/** Most characters handed to xterm in one write. */
const WRITE_CHUNK = 256 * 1024
/** Waiting output above this is shed down to OUTPUT_LOW_WATER (oldest first):
 *  the PTY has no flow control back from this view, so a console that cannot
 *  keep up (a stalled renderer, a hidden document) must not hold every byte. */
export const OUTPUT_HIGH_WATER = 8 * 1024 * 1024
const OUTPUT_LOW_WATER = 2 * 1024 * 1024

function shed(entry: TerminalEntry): void {
  while (entry.pendingBytes > OUTPUT_LOW_WATER && entry.pendingOutput.length > 1) {
    const dropped = entry.pendingOutput.shift()!
    entry.pendingBytes -= dropped.length
    entry.skipped += dropped.length
  }
}

function describeSkipped(chars: number): string {
  const size = chars >= 1024 * 1024 ? `${(chars / (1024 * 1024)).toFixed(1)} MB` : `${Math.ceil(chars / 1024)} KB`
  return `\r\n\x1b[33m[${size} of console output skipped: it arrived faster than the console could draw]\x1b[0m\r\n`
}

/** Take up to WRITE_CHUNK characters off the front of the queue. */
function takeChunk(entry: TerminalEntry): string {
  let out = ''
  while (entry.pendingOutput.length && out.length < WRITE_CHUNK) {
    const head = entry.pendingOutput[0]!
    const room = WRITE_CHUNK - out.length
    if (head.length <= room) { out += head; entry.pendingOutput.shift() }
    else { out += head.slice(0, room); entry.pendingOutput[0] = head.slice(room) }
  }
  entry.pendingBytes -= out.length
  return out
}

/** Global registry: tabId → terminal entry. Used by bridge.onOutput routing in App.tsx */
export const terminalRegistry = new Map<string, TerminalEntry>()

/** A pending batch belongs to this terminal instance, never a replacement. */
function clearSchedule(entry: TerminalEntry): void {
  if (entry.rafHandle !== null) cancelAnimationFrame(entry.rafHandle)
  if (entry.flushTimer !== null) clearTimeout(entry.flushTimer)
  entry.rafHandle = null
  entry.flushTimer = null
}

export function cancelTerminalOutput(entry: TerminalEntry): void {
  clearSchedule(entry)
  entry.pendingOutput.length = 0
  entry.pendingBytes = 0
  entry.skipped = 0
  entry.writing = false
  entry.writeId++
}

/** Hand the next chunk to xterm; the next one goes when xterm has parsed it. */
function writeNext(tabId: string, entry: TerminalEntry): void {
  if (terminalRegistry.get(tabId) !== entry || entry.writing) return
  const out = takeChunk(entry)
  const notice = entry.skipped ? describeSkipped(entry.skipped) : ''
  entry.skipped = 0
  if (!out && !notice) return
  entry.writing = true
  const id = ++entry.writeId
  // xterm retains incomplete escape sequences across writes.
  entry.terminal.write(notice + out, () => {
    if (terminalRegistry.get(tabId) !== entry || entry.writeId !== id) return
    entry.writing = false
    // A backlog goes on at parse speed; new output after it waits for a frame.
    if (entry.pendingOutput.length) writeNext(tabId, entry)
  })
}

export function queueTerminalOutput(tabId: string, entry: TerminalEntry, data: string): void {
  entry.pendingOutput.push(data)
  entry.pendingBytes += data.length
  if (entry.pendingBytes > OUTPUT_HIGH_WATER) shed(entry)
  if (entry.rafHandle !== null || entry.writing) return
  const flush = () => {
    if (terminalRegistry.get(tabId) !== entry || entry.rafHandle !== frame) return
    clearSchedule(entry)
    writeNext(tabId, entry)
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
