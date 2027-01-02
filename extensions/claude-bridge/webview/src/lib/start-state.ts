// A page's start in one reply (view:start): the config, the tab list, the saved
// pins and the active tab. It is asked when the bridge loads, before any
// component asks its own start reads, so its reply heads the delivery queue.
// Asked one by one, behind a dozen side reads, these took ~2 s on a cold open.
import type { StartState } from '@kamin/bridge-contracts/types'

let pending: Promise<StartState> | null = null
/** The host has yet to say which chat's history it sends. */
let starting = false
let waiting: (() => void) | null = null

function started(): void {
  starting = false
  const run = waiting
  waiting = null
  run?.()
}

export function askStartState(ask: () => Promise<StartState>): void {
  try {
    pending = ask()
    starting = true
    // Taken (and its failure handled) by useInit; never an unhandled rejection.
    pending.catch(started)
  } catch {
    pending = null
  }
}

// The tab whose history the host sends right behind the start reply: its viewer
// does not ask for it again (a second copy waited behind every other request).
// Only the first chat of the page can wait for it. One that opened before or after
// another has asked for itself, and the next time nothing would come.
let startReplay: string | null = null

export function noteStartReplay(tabId: string | null | undefined): void {
  startReplay = (starting && tabId) || null
  started()
}

/** Whether the host is still to send it, or to say that it does. The rows of the chat
 *  that are here already are of its running turn. */
export const startReplayDue = (tabId: string): boolean => starting || startReplay === tabId

/** Runs at once, or when the host has said it: the history of a chat asked for
 *  before that would come twice. Returns what calls it off. */
export function afterStart(run: () => void): () => void {
  if (!starting) {
    run()
    return () => {}
  }
  waiting = run
  return () => { if (waiting === run) waiting = null }
}

/** True once for the tab the host already replays, if it is the first to open. */
export function takeStartReplay(tabId: string): boolean {
  const sent = startReplay === tabId
  startReplay = null
  return sent
}

/** The reply asked at load, once: a later start (retry, folder switch) asks again. */
export function takeStartState(): Promise<StartState> | null {
  const asked = pending
  pending = null
  return asked
}
