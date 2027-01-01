import { useEffect, useLayoutEffect, useState } from 'preact/hooks'
import type { useBridge } from '../../hooks/useBridge'
import { getJsonlEntries } from '../../signals/jsonl'
import { reconnectNonce } from '../../signals/connection'
import { markOpen } from '../../signals/open-timeline'
import { setReplayProgress } from '../../signals/replay-progress'
import { boundTabId, shownTabId } from '../../signals/session-binding'
import { failTabLoad, STALLED_REASON, tabLoadFailures } from '../../signals/tab-load'
import { appliedSwitch, pendingPick, tabs } from '../../signals/tabs'
import { useJsonlReplay } from './useJsonlReplay'

// A host can omit completion, or the preparation of the first rows can stall.
// Either way the native owner of the draft needs the final binding report.
const REPLAY_WATCHDOG_MS = 20_000

/** Says which chat the page really SHOWS. During the replay of a big chat the
 *  screen still holds the previous one while `activeTabId` names the new, and a
 *  message typed against what is visible would go to a chat nobody sees: until
 *  the two agree the composer does not send. Returns the tab whose transcript is
 *  still coming, with its setter. */
export function useShownChat(bridge: ReturnType<typeof useBridge>, tab: string | null, held: number, missing: boolean, generation: number, drawn: { readonly current: number }, preparing = false) {
  const [replaying, setReplaying] = useState<string | null>(tab)
  const replayed = useJsonlReplay(bridge, tab, setReplaying, generation)

  useLayoutEffect(() => {
    if (!tab) {
      boundTabId.value = null
      return
    }
    markOpen(tab, 'activate')
    if (held > 0) markOpen(tab, 'first-entries')
    // Only rows on the screen prove it, or a replay that ended with none, also
    // while this tab was in the background: that end is not reported twice.
    else if (preparing || !replayed.has(tab)) return
    boundTabId.value = tab
    markOpen(tab, 'bound')
  }, [tab, held, preparing])

  // The host repaints its session list and title bar at the click, long before
  // the rows are here. Only the chat page reports: the tool panels show no transcript.
  // Said again after a reconnection: the host forgot this page with its connection.
  // And after every switch, also to the chat that is here already: the host lets
  // the keys of the person in only for the switch it has made last.
  const shown = shownTabId.value
  const applied = appliedSwitch.value
  const connection = reconnectNonce.value
  const pick = pendingPick.value
  // A status or error also ends the shell’s wait. Only a commit with real
  // rows can time a switch. Read the count in the layout effect after rendering.
  const ready = (id: string) => held > 0 && drawn.current > 0 && !missing && !preparing &&
    boundTabId.peek() === id && !tabLoadFailures.peek().has(id) &&
    tabs.peek().some(t => t.id === id && !t.retryAttempt)
  useLayoutEffect(() => {
    if (pick?.choice && pick.session && pick.tab && shown === pick.tab && shown === tab) {
      const shell = window as Window & { __kaminPainted?: (session: string, choice: number, tab: string, rows: boolean) => void }
      shell.__kaminPainted?.(pick.session, pick.choice, shown, ready(shown))
    }
  }, [shown, tab, pick])
  useLayoutEffect(() => {
    if (pick || !shown || shown !== tab) return
    try {
      if (applied?.tabId === shown) {
        // The shell can retire its visual cover before the ordered host report.
        const shell = window as Window & { __kaminShown?: (id: string, seq: number, generation: number, rows: boolean) => void }
        shell.__kaminShown?.(shown, applied.seq, applied.generation, ready(shown))
        bridge.reportBoundTab?.(shown, applied.seq, applied.generation)
      } else bridge.reportBoundTab?.(shown)
    } catch {
      /* older host without the channel */
    }
  }, [shown, tab, applied, connection, pick])

  // A missing conversation already has recovery actions in the composer.
  // A retry clears the failure. Give it a new deadline even if the first
  // partial replay is still held behind the cover.
  const waiting = (preparing || replaying === tab) && !!tab && !tabLoadFailures.value.has(tab)
  useEffect(() => {
    if (!waiting || missing || !tab) return
    const timer = window.setTimeout(() => {
      markOpen(tab, 'watchdog-giveup')
      setReplaying((now) => (now === tab ? null : now))
      if (drawn.current > 0) return
      // A confirmed empty conversation needs no further answer.
      if (replayed.has(tab) && !getJsonlEntries(tab).length) return
      // Giving up is a visible failure with a retry, not an empty chat. Not
      // bound: a timeout does not prove that the history is empty.
      failTabLoad(tab, STALLED_REASON)
      setReplayProgress(tab, null)
    }, REPLAY_WATCHDOG_MS)
    return () => window.clearTimeout(timer)
  }, [waiting, tab, missing])

  return [replaying, setReplaying] as const
}
