import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { matchesRange, type HistoryRange } from '@kamin/bridge-contracts/history-range'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { activeTabId } from '../../signals/tabs'
import { displaySegments } from '../../signals/compact-segments'
import { segmentNavByTab } from '../../signals/segment-nav'
import { archivedRange, getJsonlGeneration, jsonlEntriesByTab, replaceWindowWithSegment, setHistoryDetached } from '../../signals/jsonl'
import type { JsonlEntryData } from '../../types/jsonl'
import { HistoryPages, HISTORY_PAGE_SIZE } from './history-pages'

type Direction = 'older' | 'newer'
interface Pending {
  tab: string; view: string; generation: number; range?: HistoryRange
  index: number; before: number; direction: Direction
}
interface WindowNavigation {
  shift(direction: Direction): boolean
  preserve(): void
  reset(): void
  hasNewer(): boolean
}

/** The transport is bidirectional: an evicted newer page is read again using
 * its original exclusive beforePos. Only its cursor, never its text, is kept. */
export function useHistoryPaging(bridge: KaminBridgeApi, tab: string | null, view: string, generation: number, window: WindowNavigation) {
  const sessions = useRef(new Map<string, { view: string; generation: number; pages: HistoryPages<JsonlEntryData> }>())
  const saved = tab ? sessions.current.get(tab) : undefined
  const pages = useRef<HistoryPages<JsonlEntryData> | null>(null)
  pages.current = saved?.view === view && saved.generation === generation ? saved.pages : null
  const pending = useRef<Pending | null>(null)
  const fillDirection = useRef<Direction>('older')
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [retry, setRetry] = useState(0)
  const current = useRef({ tab, view, generation, window })
  current.current = { tab, view, generation, window }
  useLayoutEffect(() => {
    pending.current = null
    fillDirection.current = 'older'
    clearTimeout(timer.current)
  }, [tab, view, generation])
  useEffect(() => () => clearTimeout(timer.current), [])

  function commit(request: Pending, records: JsonlEntryData[], next: number): void {
    current.current.window.preserve()
    const rows = pages.current!.accept(request.index, request.before, next, records)
    replaceWindowWithSegment(request.tab, rows)
    setRetry(n => n + 1)
  }
  function ask(request: Pending): void {
    pending.current = request
    clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      if (pending.current !== request) return
      pending.current = null
      setRetry(n => n + 1)
    }, 15_000)
    bridge.loadOlderPage(request.tab, request.before, HISTORY_PAGE_SIZE, request.range)
  }
  function move(direction: Direction): void {
    fillDirection.current = direction
    const c = current.current
    if (pending.current || !c.tab || segmentNavByTab.peek().get(c.tab)?.status === 'loading') return
    if (c.window.shift(direction)) return
    if (!pages.current) {
      if (direction === 'newer') return
      const records = jsonlEntriesByTab.peek().get(c.tab) ?? []
      const tail = records.slice()
      const before = tail[0]?._pos
      if (typeof before !== 'number' || before <= 0) return
      pages.current = new HistoryPages(tail, before)
      sessions.current.set(c.tab, { view: c.view, generation: c.generation, pages: pages.current })
      // A tab already has a bounded resident store. Do not retain an extra
      // controller for every tab ever opened in this document.
      while (sessions.current.size > 8) {
        const oldest = sessions.current.keys().next().value!
        sessions.current.delete(oldest)
        setHistoryDetached(oldest, false)
      }
      setHistoryDetached(c.tab, true)
    }
    const target = pages.current.target(direction)
    if (!target) return
    const range = archivedRange(c.tab) ?? (() => {
      const segs = displaySegments.peek()
      const latest = segs[segs.length - 1]
      return latest?.fromTs ? { fromTs: latest.fromTs, toTs: latest.toTs } : undefined
    })()
    const request: Pending = { tab: c.tab, view: c.view, generation: c.generation, range, index: target.index, before: target.before, direction }
    if (target.records) commit(request, target.records, target.records[0]?._pos ?? 0)
    else ask(request)
  }
  const moveRef = useRef(move)
  moveRef.current = move
  useEffect(() => bridge.onOlderPage((id, p) => {
    const request = pending.current
    const c = current.current
    if (!request || request.tab !== id || id !== activeTabId.peek() || c.view !== request.view || c.generation !== request.generation) return
    if (getJsonlGeneration(id) !== request.generation || p.beforePos !== request.before || !matchesRange(request.range, p)) return
    pending.current = null
    clearTimeout(timer.current)
    if (p.unavailable) return
    const next = p.nextPos ?? 0
    // Empty pages can contain only host metadata. Walk their cursor without
    // evicting the visible anchor's page.
    if (!p.records.length && next > 0 && next < request.before) {
      ask({ ...request, before: next })
      return
    }
    commit(request, p.records, next)
  }), [bridge])
  function jumpToEnd(): void {
    pending.current = null
    clearTimeout(timer.current)
    if (pages.current && tab) {
      if (archivedRange(tab)) {
        replaceWindowWithSegment(tab, pages.current.latestRecords())
      } else setHistoryDetached(tab, false)
    }
    if (tab) sessions.current.delete(tab)
    pages.current = null
    current.current.window.reset()
  }
  return { older: () => moveRef.current('older'), newer: () => moveRef.current('newer'), fill: () => moveRef.current(fillDirection.current), jumpToEnd, retry, hasNewer: () => !!pages.current?.hasNewer || current.current.window.hasNewer() }
}
