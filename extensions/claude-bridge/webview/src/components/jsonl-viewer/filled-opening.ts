import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { useLongWait } from '../../lib/wait-clock'
import { viewportUnfilled } from './fill-viewport'
import { HISTORY_LATE_MS } from './history-coming'
import type { RowWindow } from './row-window'

/** The newest records of a chat can draw next to nothing: a warning of a hook after a
 *  hundred lines of bookkeeping. Shown alone at the top of an empty screen they look like
 *  a chat that lost its history, and move when it comes. So a chat that opens is measured
 *  before its first paint, and while its rows do not fill the screen and older ones
 *  exist, it stays behind its cover. Once shown it never goes back. */
export function useFilledOpening(tab: string | null, held: number) {
  const [short, setShort] = useState<{ tab: string; held: number } | null>(null)
  const shown = useRef<string | null>(null)
  const late = useLongWait(short !== null && short.tab === tab && tab, HISTORY_LATE_MS)
  return {
    /** Until the next rows are here: then they are measured together. */
    waits: short !== null && short.tab === tab && short.held === held && !late,
    /** `more`: older rows can still come. */
    useMeasured(container: { current: HTMLElement | null }, rows: RowWindow, more: boolean): void {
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
