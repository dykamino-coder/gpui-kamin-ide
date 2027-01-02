import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { useLongWait } from '../../lib/wait-clock'
import { getJsonlEntries } from '../../signals/jsonl'
import { viewportUnfilled } from './fill-viewport'
import { HISTORY_LATE_MS } from './history-coming'
import type { RowWindow } from './row-window'

/** The newest records of a chat can draw next to nothing: a warning of a hook after a
 *  hundred lines of bookkeeping. Shown alone at the top of an empty screen they look like
 *  a chat that lost its history, and move when it comes. So a chat that opens is measured
 *  before its first paint, and while its rows do not fill the screen and older ones
 *  exist, it stays behind its cover. Once shown it never goes back.
 *  `more`: older rows can still come. */
export function useFilledOpening(tab: string | null, held: number, rows: RowWindow, older: { onNearTop(fill?: boolean): void; retries: number }, more: boolean) {
  const [short, setShort] = useState<{ tab: string; held: number } | null>(null)
  const shown = useRef<string | null>(null)
  const late = useLongWait(short !== null && short.tab === tab && tab, HISTORY_LATE_MS)
  // Until the next rows are here: then they are measured together.
  const filling = rows.waiting.current = short !== null && short.tab === tab && short.held === held && !late && more
  const { onNearTop, retries } = older
  return {
    filling,
    /** `loading`: the newest rows themselves are still on their way. */
    useMeasured(container: { current: HTMLElement | null }, loading: boolean): void {
      // The rows that came since the measure may fill the screen. A page asked for on
      // top of them stayed in the live store, where a reader's scroll keeps none.
      useEffect(() => {
        if (filling && !loading && tab && getJsonlEntries(tab).length === held) onNearTop(true)
      }, [filling, loading, held, onNearTop, retries])
      useLayoutEffect(() => {
        // An opening chat says that it is empty until its first rows are here.
        if (!tab || shown.current === tab || !rows.drawn.current) return
        const host = container.current?.closest<HTMLElement>('.chat-panel')
        if (host && !rows.hidden.current && more && !late && viewportUnfilled(host.scrollHeight, host.clientHeight, 0)) return setShort({ tab, held })
        shown.current = tab
        setShort(null)
      })
    },
  }
}
