import type { Terminal } from '@xterm/xterm'
import type { FitAddon } from '@xterm/addon-fit'
import { terminalSnapshots } from './terminal-snapshots'
import { consolesHosted, restartColdOutput } from './terminal-cold'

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
  /** Characters queued and characters xterm has parsed, since the entry began. */
  queued: number
  parsed: number
  /** Stamped frames not parsed yet: the server's mark and where the frame ends in `queued`. */
  marks: Array<{ mark: number; end: number }>
  /** The server stamps this console's output: it waits for what we report. */
  flowControlled: boolean
}

export function createTerminalEntry(terminal: Terminal, fitAddon: FitAddon): TerminalEntry {
  return { terminal, fitAddon, needsClear: false, pendingOutput: [], rafHandle: null, flushTimer: null,
    pendingBytes: 0, writing: false, writeId: 0, skipped: 0, queued: 0, parsed: 0, marks: [], flowControlled: false }
}

/** Most characters handed to xterm in one write. */
const WRITE_CHUNK = 256 * 1024
/** Output waiting above this is shed down to OUTPUT_LOW_WATER, oldest first,
 *  but only where no CLI waits for this view: output of a server without
 *  console flow control, or any output while the document is hidden (a
 *  background page parses slowly and withdraws from the count). Output the
 *  server holds its CLI for is never shed: it cannot pile up this far. */
export const OUTPUT_HIGH_WATER = 8 * 1024 * 1024
const OUTPUT_LOW_WATER = 2 * 1024 * 1024

type DrawnReporter = (tabId: string, mark: number | null) => void
let reportDrawn: DrawnReporter | null = null
/** Where this view reports drawn console output (null: nowhere). */
export function setTerminalDrawnReporter(reporter: DrawnReporter | null): void {
  reportDrawn = reporter
}

let documentHidden = false
/** A hidden document stops counting for the server: its CLIs run on without
 *  waiting for it, and it reports again once shown and drawing. */
export function setTerminalDocumentHidden(hidden: boolean): void {
  if (documentHidden === hidden) return
  documentHidden = hidden
  if (!hidden) return
  for (const [tabId, entry] of terminalRegistry) if (entry.flowControlled) reportDrawn?.(tabId, null)
}

function waitedFor(entry: TerminalEntry): boolean {
  return entry.flowControlled && !documentHidden
}

/** Report the last stamped frame that ends at or before `upTo`. */
function settleMarks(tabId: string, entry: TerminalEntry, upTo: number): void {
  const { marks } = entry
  let count = 0
  while (count < marks.length && marks[count]!.end <= upTo) count++
  if (!count) return
  const last = marks[count - 1]!.mark
  if (count === marks.length) marks.length = 0
  else marks.splice(0, count)
  if (!documentHidden) reportDrawn?.(tabId, last)
}

function tabOf(entry: TerminalEntry): string | undefined {
  for (const [tabId, candidate] of terminalRegistry) if (candidate === entry) return tabId
  return undefined
}

function shed(entry: TerminalEntry): void {
  let count = 0
  while (entry.pendingBytes > OUTPUT_LOW_WATER && count + 1 < entry.pendingOutput.length) {
    const dropped = entry.pendingOutput[count++]!
    entry.pendingBytes -= dropped.length
    entry.skipped += dropped.length
    // Skipped output is consumed: its frames are done with.
    entry.parsed += dropped.length
  }
  entry.pendingOutput.splice(0, count)
}

function describeSkipped(chars: number): string {
  const size = chars >= 1024 * 1024 ? `${(chars / (1024 * 1024)).toFixed(1)} MB` : `${Math.ceil(chars / 1024)} KB`
  return `\r\n\x1b[33m[${size} of console output skipped: it arrived faster than the console could draw]\x1b[0m\r\n`
}

/** Take up to WRITE_CHUNK characters off the front of the queue. */
function takeChunk(entry: TerminalEntry): string {
  let out = ''
  const queue = entry.pendingOutput
  let count = 0
  while (count < queue.length && out.length < WRITE_CHUNK) {
    const head = queue[count]!
    const room = WRITE_CHUNK - out.length
    if (head.length <= room) { out += head; count++ }
    else { out += head.slice(0, room); queue[count] = head.slice(room) }
  }
  if (count === queue.length) queue.length = 0
  else if (count) queue.splice(0, count)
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
  // Discarded output waits nowhere: it counts as drawn for the server's flow.
  const tabId = entry.marks.length ? tabOf(entry) : undefined
  if (tabId !== undefined) settleMarks(tabId, entry, Infinity)
  entry.marks.length = 0
  entry.parsed = entry.queued
}

/** The console of `tabId` goes away: it no longer counts as drawing output. */
export function releaseTerminalEntry(tabId: string, entry: TerminalEntry): void {
  if (terminalRegistry.get(tabId) !== entry) return
  entry.marks.length = 0
  cancelTerminalOutput(entry)
  terminalRegistry.delete(tabId)
  if (entry.flowControlled) reportDrawn?.(tabId, null)
  for (const run of readers) run()
}

const readers = new Set<() => void>()
/** `run` after a console has read all that waited for it, or went away. */
export function onTerminalRead(run: () => void): () => void {
  readers.add(run)
  return () => { readers.delete(run) }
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
    entry.parsed += out.length
    settleMarks(tabId, entry, entry.parsed)
    // A backlog goes on at parse speed; new output after it waits for a frame.
    if (entry.pendingOutput.length) writeNext(tabId, entry)
    else for (const run of readers) run()
  })
}

/** `mark` is the server's stamp on a flow-controlled frame (absent: unstamped). */
export function queueTerminalOutput(tabId: string, entry: TerminalEntry, data: string, mark?: number): void {
  entry.pendingOutput.push(data)
  entry.pendingBytes += data.length
  entry.queued += data.length
  if (mark !== undefined) {
    entry.flowControlled = true
    entry.marks.push({ mark, end: entry.queued })
  }
  if (!waitedFor(entry) && entry.pendingBytes > OUTPUT_HIGH_WATER) shed(entry)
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
  } else if (consolesHosted()) restartColdOutput(tabId)
  terminalSnapshots.reset(tabId)
}
