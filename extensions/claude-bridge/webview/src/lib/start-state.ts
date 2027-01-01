// A page's start in one reply (view:start): the config, the tab list, the saved
// pins and the active tab. It is asked when the bridge loads, before any
// component asks its own start reads, so its reply heads the delivery queue.
// Asked one by one, behind a dozen side reads, these took ~2 s on a cold open.
import type { StartState } from '@kamin/bridge-contracts/types'

let pending: Promise<StartState> | null = null

export function askStartState(ask: () => Promise<StartState>): void {
  try {
    pending = ask()
    // Taken (and its failure handled) by useInit; never an unhandled rejection.
    pending.catch(() => {})
  } catch {
    pending = null
  }
}

// The tab whose history the host sends right behind the start reply: its viewer
// does not ask for it again (a second copy waited behind every other request).
let startReplay: string | null = null

export function noteStartReplay(tabId: string | null | undefined): void {
  startReplay = tabId || null
}

/** Whether the host is still to send it. */
export const startReplayDue = (tabId: string): boolean => startReplay === tabId

/** True once for the tab the host already replays. */
export function takeStartReplay(tabId: string): boolean {
  if (startReplay !== tabId) return false
  startReplay = null
  return true
}

/** The reply asked at load, once: a later start (retry, folder switch) asks again. */
export function takeStartState(): Promise<StartState> | null {
  const asked = pending
  pending = null
  return asked
}
