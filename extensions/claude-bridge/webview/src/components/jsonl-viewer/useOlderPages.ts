import type { HistoryRange } from '@kamin/bridge-contracts/history-range'
import { useSignal } from '@preact/signals'
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { useBridge } from '../../hooks/useBridge'
import { clearTabLoad, failTabLoad, STALLED_REASON } from '../../signals/tab-load'
import { archivedRange, getJsonlGeneration, getJsonlEntries, prependJsonlEntries, SCROLL_UP_MAX, STORE_WINDOW } from '../../signals/jsonl'
import { segmentNavByTab } from '../../signals/segment-nav'
import { activeTabId } from '../../signals/tabs'
import { chatAtBottom } from '../../signals/ui'
import { olderPageIsStale, olderPageOutcome } from './fill-viewport'
import { olderPageRequest } from './older-page-request'
import type { RowWindow } from './row-window'

type Segment = ReturnType<typeof archivedRange> | null
type Bridge = ReturnType<typeof useBridge>

class ThumbHold {
  dragging = false
  release: (() => void) | undefined
  drag = (active: boolean) => {
    this.dragging = active
    if (active) return
    const apply = this.release
    this.release = undefined
    apply?.()
  }
}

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
  // A prepend changes the scrollbar's range. Keep at most the one pending
  // page until the thumb is released, scoped to this exact history.
  const thumb = useMemo(() => new ThumbHold(), [tab, segment, generation])
  const pending = useRef<ReturnType<typeof olderPageRequest> | null>(null)
  const cursor = useRef<number | null>(null)
  const atStart = useRef(false)
  const edge = useSignal<{ page: PageRequest; failed: boolean } | null>(null)
  const timedOut = useRef<number | null>(null)

  const request = useCallback((asked: PageRequest) => {
    const { tab: id, before, fill } = asked
    if (rows.drawn.current) edge.value = { page: asked, failed: false }
    const current = () => id === activeTabId.peek() && asked.segment === archivedRange(id) &&
      asked.generation === getJsonlGeneration(id)
    const page = olderPageRequest(bridge, {
      tab: id, before, range: pageRange(asked.segment), current,
      failed(reason) {
        if (rows.drawn.current || rows.waiting.current) {
          // The loader itself can make a short chat tall enough to stop the
          // viewport check. Give its first silent fill the same second try.
          if (fill && reason === 'timeout' && timedOut.current !== before) {
            timedOut.current = before
            return request(asked)
          }
          edge.value = { page: asked, failed: true }
          return
        }
        // A silent host gives an empty viewport another chance to fill. Two
        // unanswered requests or an exhausted retry must also offer an action.
        if (reason === 'unavailable' || timedOut.current === before)
          failTabLoad(id, STALLED_REASON)
        if (reason === 'timeout') {
          timedOut.current = before
          setRetries((n) => n + 1)
        }
      },
      received: function apply(reply) {
        if (thumb.dragging) {
          thumb.release = () => { if (current()) apply(reply) }
          return
        }
        edge.value = null
        if (olderPageIsStale(chatAtBottom.peek(), fill)) return
        timedOut.current = null
        clearTabLoad(id)
        cursor.current = reply.nextPos ?? null
        const { records } = reply
        if (records.length && prependJsonlEntries(id, records)) return rows.growFor(records.length)
        // An empty or duplicate page can still move the cursor back.
        atStart.current = olderPageOutcome(reply, before) === 'start'
        if (!atStart.current) request({ ...asked, before: reply.nextPos! })
        else setRetries((n) => n + 1)
      },
    })
    pending.current = page
    page.send()
  }, [bridge, thumb])

  useEffect(() => {
    // A server that came back sends the same chat again. The row stays until the
    // next request takes it over: without it the feed would jump for a moment.
    const shown = edge.peek()?.page
    edge.value = shown && shown.tab === tab && shown.segment === segment
      ? { page: { ...shown, generation }, failed: false }
      : null
    timedOut.current = cursor.current = null
    atStart.current = false
    setDeep(null)
    return () => pending.current?.cancel()
  }, [tab, segment, generation])

  /** Where the held rows begin in the file; undefined when nothing says so. */
  const begin = (id: string) => {
    // Local rows can precede the first persisted record after a host restart.
    const first = getJsonlEntries(id).find((row) => typeof row._pos === 'number')?._pos
    // The part of the history around the reader's place comes without this cursor.
    return cursor.current === null ? first : Math.min(cursor.current, first ?? Infinity)
  }

  const onNearTop = useCallback((fill = false) => {
    if (thumb.dragging) {
      thumb.release ??= () => onNearTop(fill)
      return
    }
    if (rows.growing.current) return
    if (pending.current?.active()) return pending.current.send()
    // Rows already held come first: no request.
    if (rows.hidden.current > 0) return rows.growHeld(fill)
    if (edge.peek()?.failed || atStart.current || !tab || segmentNavByTab.peek().get(tab)?.status === 'loading') return
    const store = getJsonlEntries(tab)
    const before = begin(tab)
    // A placeholder before replay has no cursor. It cannot prove the start of history.
    if (typeof before !== 'number') return
    if (before <= 0) {
      edge.value = null
      return
    }
    const page = { tab, before, generation: getJsonlGeneration(tab), segment: archivedRange(tab) }
    if (store.length >= SCROLL_UP_MAX || (store.length >= STORE_WINDOW && !fill)) setDeep(page)
    else request({ ...page, fill })
  }, [tab, request, thumb])

  const notice = edge.value
  const showing = notice?.page
  const status = showing && showing.tab === tab && showing.segment === segment
    ? {
        tab: showing.tab, failed: notice.failed,
        retry() {
          const before = begin(showing.tab)
          if (edge.peek() !== notice || before === undefined) return
          pending.current?.cancel()
          request({ ...showing, before, fill: showing.fill || chatAtBottom.peek() })
        },
      }
    : null
  return {
    status,
    /** Where the pages outside the store begin. */
    deep: deep && deep.tab === tab && deep.segment === segment && deep.generation === generation ? deep : null,
    dropDeep: () => setDeep(null),
    onNearTop,
    drag: thumb.drag,
    retries,
    loading: () => thumb.dragging || !!pending.current?.active(),
    /** The held rows are not the start of the history. */
    above: () => !!tab && !atStart.current && (begin(tab) ?? 0) > 0,
    /** The store let its older rows go: they are read from its first row again. */
    restart() {
      edge.value = null
      atStart.current = false
      cursor.current = null
    },
  }
}
