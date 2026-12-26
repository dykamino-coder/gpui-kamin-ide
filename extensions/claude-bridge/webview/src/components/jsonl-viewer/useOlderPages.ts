import type { HistoryRange } from '@kamin/bridge-contracts/history-range'
import { matchesRange } from '@kamin/bridge-contracts/history-range'
import { useCallback, useEffect, useRef, useState } from 'preact/hooks'
import type { useBridge } from '../../hooks/useBridge'
import { clearTabLoad, failTabLoad, STALLED_REASON } from '../../signals/tab-load'
import { archivedRange, getJsonlGeneration, getJsonlEntries, prependJsonlEntries, SCROLL_UP_MAX, STORE_WINDOW } from '../../signals/jsonl'
import { segmentNavByTab } from '../../signals/segment-nav'
import { activeTabId } from '../../signals/tabs'
import { chatAtBottom } from '../../signals/ui'
import { olderPageIsStale, olderPageOutcome, pageStart } from './fill-viewport'
import type { RowWindow } from './row-window'

/** Records of one page read from disk. */
export const OLDER_PAGE = 400
/** A page whose reply does not come within this long is given up, and the same
 *  cursor is asked for again: by the next approach to the top, or at once when
 *  the page was asked for to fill the viewport. */
export const OLDER_PAGE_TIMEOUT_MS = 15_000
/** The mirror may answer before the host reconnects: no tight loop while offline. */
const UNAVAILABLE_RETRY_MS = 1500

type Segment = ReturnType<typeof archivedRange> | null
type Bridge = ReturnType<typeof useBridge>
type OlderPage = Parameters<Parameters<Bridge['onOlderPage']>[0]>[1]

/** An archive click fixes the upper boundary; the reader can keep scrolling past
 *  the lower one into the preceding compact. */
export function pageRange(segment: Segment | undefined): HistoryRange | undefined {
  return segment ? { fromTs: '', toTs: segment.toTs } : undefined
}

interface PageRequest {
  tab: string
  segment: Segment
  generation: number
  before: number
  /** Asked for because the rows did not fill the viewport, not by a scroll. */
  fill: boolean
}

/** Pages older than what the store holds. It grows upward on demand: holding a
 *  whole marathon transcript is what drove the page out of memory. Past its
 *  budget the cold pages stay outside it (ArchivePages, from `deep` on). */
export function useOlderPages(opts: {
  bridge: Bridge
  tab: string | null
  segment: Segment
  /** A transcript replaced in the same tab (compact → new file) is a new history. */
  generation: number
  window: RowWindow
}) {
  const { bridge, tab, segment, generation, window: rows } = opts
  const [deep, setDeep] = useState<Omit<PageRequest, 'fill'> | null>(null)
  // Bumped when a page was given up, so that the check of the viewport runs again.
  const [retries, setRetries] = useState(0)
  const pending = useRef<PageRequest | null>(null)
  const cursor = useRef<number | null>(null)
  const atStart = useRef(false)
  const missed = useRef<number | null>(null)
  const timer = useRef<number | undefined>(undefined)

  /** The page at `before` did not come. True when it had failed once already. */
  const missedAgain = (before: number): boolean => {
    const again = missed.current === before
    missed.current = before
    // Nothing is on the screen to scroll up from: say that, with a way to ask again.
    if (again && !rows.drawn.current) failTabLoad(activeTabId.peek()!, STALLED_REASON)
    return again
  }

  const request = useCallback((page: PageRequest) => {
    pending.current = page
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      if (pending.current !== page) return
      pending.current = null
      missedAgain(page.before)
      setRetries((n) => n + 1)
    }, OLDER_PAGE_TIMEOUT_MS)
    bridge.loadOlderPage(page.tab, page.before, OLDER_PAGE, pageRange(page.segment))
  }, [bridge])
  useEffect(() => () => window.clearTimeout(timer.current), [])
  // Paging starts over, even when the previous history had reached its start.
  useEffect(() => {
    window.clearTimeout(timer.current)
    missed.current = cursor.current = pending.current = null
    atStart.current = false
    setDeep(null)
  }, [tab, segment, generation])

  /** Where the held rows begin in the file; undefined when nothing says so. */
  const begin = (id: string) =>
    // Local rows can precede the first persisted record after a host restart.
    cursor.current ?? getJsonlEntries(id).find((row) => typeof row._pos === 'number')?._pos

  const onNearTop = useCallback((fill = false) => {
    if (rows.growing.current || pending.current) return
    // Rows already held come first: no request.
    if (rows.hidden.current > 0) return rows.growHeld(fill)
    if (atStart.current || !tab || segmentNavByTab.peek().get(tab)?.status === 'loading') return
    const store = getJsonlEntries(tab)
    const before = begin(tab)
    // A placeholder before replay has no cursor. It cannot prove the start of history.
    if (typeof before !== 'number' || before <= 0) return
    const page = { tab, before, generation: getJsonlGeneration(tab), segment: archivedRange(tab) }
    if (store.length >= SCROLL_UP_MAX || (store.length >= STORE_WINDOW && !fill)) setDeep(page)
    else request({ ...page, fill })
  }, [tab, request])

  useEffect(() => {
    const unavailable = ({ fill, before }: PageRequest) => {
      // Not the start: the next approach to the top asks for the same page, and
      // a reader's gesture can ask at once.
      if (!fill || missedAgain(before)) return
      timer.current = window.setTimeout(() => setRetries((n) => n + 1), UNAVAILABLE_RETRY_MS)
    }
    return bridge.onOlderPage((id: string, reply: OlderPage) => {
      const page = { ...reply, nextPos: pageStart(reply, reply.beforePos) }
      const asked = pending.current
      if (id !== activeTabId.value || asked?.tab !== id || asked.segment !== archivedRange(id)) return
      // A late page of the transcript this tab held before its replacement.
      if (asked.generation !== getJsonlGeneration(id)) return
      if (page.beforePos !== asked.before || !matchesRange(pageRange(asked.segment), page)) return
      pending.current = null
      window.clearTimeout(timer.current)
      // The reader went back to the end meanwhile: no rows above for nobody.
      if (olderPageIsStale(chatAtBottom.peek(), asked.fill)) return
      if (page.unavailable) return unavailable(asked)
      missed.current = null
      clearTabLoad(id)
      cursor.current = page.nextPos ?? null
      const { records } = page
      if (records?.length > 0 && prependJsonlEntries(id, records)) return rows.growFor(records.length)
      // A page that adds nothing (empty, or every row already held) is not the
      // start of history while the cursor still moves: keep walking back.
      atStart.current = olderPageOutcome(page, asked.before) === 'start'
      if (!atStart.current) request({ ...asked, before: page.nextPos! })
      else setRetries((n) => n + 1) // the end of the search is shown
    })
  }, [])

  return {
    /** Where the pages outside the store begin. */
    deep: deep && deep.tab === tab && deep.segment === segment && deep.generation === generation ? deep : null,
    dropDeep: () => setDeep(null),
    onNearTop,
    retries,
    loading: () => !!pending.current,
    /** The held rows are not the start of the history. */
    above: () => !!tab && !atStart.current && (begin(tab) ?? 0) > 0,
    /** The store let its older rows go: they are read from its first row again. */
    restart() {
      atStart.current = false
      cursor.current = null
    },
  }
}
