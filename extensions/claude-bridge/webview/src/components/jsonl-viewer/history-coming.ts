// The rows of a chat that are here, but are not yet the chat.
import { useLayoutEffect, useRef } from 'preact/hooks'
import { startReplayDue } from '../../lib/start-state'
import { useLongWait } from '../../lib/wait-clock'
import { getJsonlEntries } from '../../signals/jsonl'
import { askedHistories, copyComes, openingTabs } from '../../signals/tab-load'

/** A history that takes longer no longer hides what there is, and what the person has sent. */
export const HISTORY_LATE_MS = 3_000

/** `gathering`: a part of the history is here, and nothing is shown yet. `ahead`: only
 *  rows that came before the answer to this page; a message sent now is shown. */
export function useHistoryComing(tab: string | null): { gathering: boolean; ahead: boolean } {
  const rows = tab ? getJsonlEntries(tab) : []
  const copyAwaited = !!tab && copyComes(tab, rows)
  const copyLate = useLongWait(copyAwaited && tab, HISTORY_LATE_MS)
  // The first drawing of a chat comes before the question (useJsonlReplay). Rows shown
  // by it alone would end the wait, and the sign would begin anew.
  const drawn = useRef<string | null>(null)
  useLayoutEffect(() => { drawn.current = tab }, [tab])
  const asked = askedHistories.value
  const early = !!tab && rows.length > 0 && (asked.has(tab) || (drawn.current !== tab && startReplayDue(tab)))
  const answerLate = useLongWait(early && tab, HISTORY_LATE_MS)
  return {
    gathering: !!tab && (openingTabs.value.has(tab) || (copyAwaited && !copyLate)),
    ahead: early && !answerLate,
  }
}
