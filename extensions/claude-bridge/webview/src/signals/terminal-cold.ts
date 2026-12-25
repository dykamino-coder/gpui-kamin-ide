// Consoles without a live xterm (W12). A view keeps xterm instances only for
// the console shown now and the few shown before it; every other tab's output
// waits here as text, bounded, and is drawn on top of the tab's remount
// snapshot when its console is shown again. Past the bound the held text and
// the snapshot are dropped and the shown console asks the CLI to redraw.
import { terminalSnapshots } from './terminal-snapshots'

/** Consoles with a live xterm in one view: the shown one and the last ones shown. */
export const WARM_TERMINALS = 3
/** Characters of output one cold console holds before it gives up and redraws. */
export const COLD_OUTPUT_LIMIT = 1024 * 1024

export interface ColdChunk { data: string; mark?: number }
interface Cold { chunks: ColdChunk[]; chars: number; lost: boolean; pendingClear: boolean; fragments: number }
export interface ColdOutput { chunks: ColdChunk[]; lost: boolean; needsClear?: true }

const cold = new Map<string, Cold>()
let recent: string[] = []
let hosts = 0

/** Chats whose console this document holds whole: the host gave it so far, and
 *  nothing after it was missed. A console drawn for any other chat asks for it. */
const whole = new Set<string>()
let ask: ((tabId: string) => void) | null = null
/** Consoles mounted before the page listens to the host. */
const early = new Set<string>()

export function setConsoleAsker(asker: ((tabId: string) => void) | null): void {
  ask = asker
  if (!asker) return
  for (const tabId of early) asker(tabId)
  early.clear()
}

/** The console of `tabId` is drawn here from now on. */
export function askConsole(tabId: string): void {
  if (whole.has(tabId)) return
  if (ask) ask(tabId)
  else early.add(tabId)
}

export function consoleWhole(tabId: string): boolean { return whole.has(tabId) }
/** The host gave the whole console of `tabId`. */
export function noteConsoleWhole(tabId: string): void { whole.add(tabId) }
/** Output of these chats (absent: of any chat) did not arrive here. */
export function noteConsolesMissed(tabIds: readonly string[] = [...whole]): void {
  for (const tabId of tabIds) whole.delete(tabId)
}

/** A console panel is mounted in this view: output of its cold tabs is held.
 *  A view with no console panel (plan, agents) holds nothing. */
export function hostConsoles(): () => void {
  hosts++
  let released = false
  return () => {
    if (released) return
    released = true
    if (--hosts > 0) return
    // Output is dropped from now on.
    cold.clear()
    whole.clear()
  }
}

export function consolesHosted(): boolean {
  return hosts > 0
}

/** Tabs whose console keeps a live xterm, most recently shown first. */
export function warmTerminalTabs(active: string | null, tabIds: readonly string[]): string[] {
  const open = new Set(tabIds)
  recent = recent.filter(id => open.has(id) && id !== active)
  if (active && open.has(active)) recent.unshift(active)
  recent = recent.slice(0, WARM_TERMINALS)
  return [...recent]
}

function coldOf(tabId: string): Cold {
  let entry = cold.get(tabId)
  if (!entry) cold.set(tabId, entry = { chunks: [], chars: 0, lost: false, pendingClear: false, fragments: 0 })
  return entry
}

/** Output for a console with no live xterm in this view. */
export function holdColdOutput(tabId: string, data: string, mark?: number): void {
  const entry = coldOf(tabId)
  if (entry.pendingClear) {
    // A new process owns the screen: nothing before it is drawn again.
    entry.pendingClear = false
    entry.fragments = 0
    entry.chunks = []
    entry.chars = 0
    entry.lost = false
    terminalSnapshots.reset(tabId)
  }
  if (entry.lost) return
  if (entry.chars + data.length > COLD_OUTPUT_LIMIT) {
    entry.chunks = []
    entry.chars = 0
    entry.lost = true
    whole.delete(tabId)
    terminalSnapshots.reset(tabId)
    return
  }
  const chunks = entry.chunks
  const last = chunks.at(-1)
  if (!data && last) {
    if (mark !== undefined) last.mark = mark
    return
  }
  chunks.push(mark === undefined ? { data } : { data, mark })
  entry.chars += data.length
  // The character limit alone permits a million tiny frame objects. Fold
  // each group once. Acknowledgements are cumulative, so the final mark
  // covers every preceding frame after xterm has parsed the combined text.
  if (++entry.fragments === 128) {
    const group = chunks.splice(-entry.fragments)
    const data = group.map(chunk => chunk.data).join('')
    const mark = group.reverse().find(chunk => chunk.mark !== undefined)?.mark
    chunks.push(mark === undefined ? { data } : { data, mark })
    entry.fragments = 0
  }
}

/** The session's process ended or is replaced: `notice` shows under the old
 *  screen, and the next output starts a clean one. */
export function restartColdOutput(tabId: string, notice?: string): void {
  if (notice) holdColdOutput(tabId, notice)
  coldOf(tabId).pendingClear = true
}

/** What waited for this console, once; undefined when nothing did. */
export function takeColdOutput(tabId: string): ColdOutput | undefined {
  const entry = cold.get(tabId)
  if (!entry) return undefined
  cold.delete(tabId)
  return { chunks: entry.chunks, lost: entry.lost, ...(entry.pendingClear ? { needsClear: true as const } : {}) }
}

export function dropColdOutput(tabId: string): void {
  cold.delete(tabId)
  whole.delete(tabId)
}
