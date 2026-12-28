import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { matchesRange, type HistoryRange } from '@kamin/bridge-contracts/history-range'
import { isChatStoredEntry } from '@kamin/bridge-client/transcript'
import { useBridge } from '../../hooks/useBridge'
import { trimHeavyToolResults } from '../../signals/heavy-tool-result'
import { buildToolResultMap, joinAnswers, toolUses, type ToolResultMap } from '@kamin/bridge-client/chat-view'
import { segmentIndexByTab } from '../../signals/all-segments'
import { leftRows } from '../../signals/compact-segments'
import { pageStart } from './fill-viewport'
import type { JsonlEntryData } from '../../types/jsonl'
import { ArchiveContent } from './ArchiveContent'

type Page = {
  before: number
  /** Where the page before this one ends, once this one is read. */
  older?: number
  failed?: boolean
  height: number
  entries?: JsonlEntryData[]
  /** The reader is below the page. */
  above?: boolean
  /** All rows are drawn, so the page takes their height. */
  ready?: boolean
}
type Props = { tab: string; before: number; range?: HistoryRange }

/** Space of a page not read yet: enough for the observer to see it come near. */
const UNREAD_PX = 1

/** A page not drawn yet keeps its height. Its rows may stand at its end, as far as
 *  the reader below will see them. They are not absolutely positioned: a change of
 *  that anywhere in the chat stops scroll anchoring for the frame. */
const reserved = ({ height, above }: Page) => ({
  height, contain: 'strict', overflowAnchor: 'none', display: 'flex', flexDirection: 'column',
  justifyContent: above ? 'flex-end' : 'flex-start',
})

/** The page starts above what the reader sees: its rows end where the reader's begin. */
function isAbove(page: Element | null, host: HTMLElement): boolean {
  return !!page && page.getBoundingClientRect().top <= host.getBoundingClientRect().top + 1
}

// Once the signal store reaches its memory ceiling, continue walking disk
// cursors. Retain measured space and cursors only for distant pages. The live
// store stays intact, so returning to the running turn needs no replay.
export function ArchivePages({ tab, before, range }: Props) {
  const bridge = useBridge()
  const [pages, setPages] = useState<Page[]>(() => [{ before, height: UNREAD_PX }])
  const left = segmentIndexByTab.value.get(tab)?.left
  const previousResults = useRef<ToolResultMap>(new Map())
  const results = useMemo(() => {
    // Only a loaded call on the retained branch owns a result. When the call
    // leaves the viewport the result becomes a standalone row again.
    const entries = pages.flatMap(page => page.entries ?? [])
    const gone = leftRows(entries, left)
    const kept = entries.filter(row => !row.isSidechain && !(row.uuid && gone?.has(row.uuid)))
    const map = buildToolResultMap(kept)
    if (map.size) {
      const owners = new Set(kept.flatMap(row => toolUses(row).map(block => block.id)))
      for (const [id, result] of map) {
        if (!owners.has(id)) map.delete(id)
        else {
          const old = previousResults.current.get(id)
          if (old && old.content === result.content && old.isError === result.isError && old.fullLen === result.fullLen
            && old.unfinished === result.unfinished && old.answeredLater === result.answeredLater) map.set(id, old)
        }
      }
    }
    previousResults.current = map
    return map.size ? map : undefined
  }, [pages, left])
  const shown = useRef(pages)
  shown.current = pages
  const arrival = useRef<{ cursor: number; top: number; height: number } | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const watcher = useRef<IntersectionObserver | null>(null)
  useEffect(() => {
    const el = root.current!
    const host = el.closest<HTMLElement>('.chat-panel')!
    type Read = { before: number; chunks: JsonlEntryData[][] }
    const pending = new Map<number, { timer: number; read: Read }>()
    const failed = (cursor: number) => {
      // A synchronous send failure must not let its timer cancel a later retry.
      const request = pending.get(cursor)
      if (!request) return
      window.clearTimeout(request.timer)
      pending.delete(cursor)
      setPages((old) => old.map((p) => (p.before === request.read.before ? { ...p, failed: true } : p)))
    }
    const ask = (cursor: number, read: Read = { before: cursor, chunks: [] }) => {
      if (pending.has(cursor)) return
      if ([...pending.values()].some(item => item.read.before === read.before)) return
      pending.set(cursor, { timer: window.setTimeout(() => failed(cursor), 15000), read })
      try {
        bridge.loadOlderPage(tab, cursor, 64, range)
      } catch {
        failed(cursor)
      }
    }
    // Ignore a late response after its spacer leaves the preload zone.
    const nearby = new Set<number>()
    const observer = new IntersectionObserver(
      (events) => {
        for (const event of events) {
          const node = event.target as HTMLElement
          const cursor = Number(node.dataset.cursor)
          if (event.isIntersecting) {
            nearby.add(cursor)
            if (!node.dataset.loaded && !node.dataset.failed) ask(cursor)
          } else {
            nearby.delete(cursor)
            if (!node.dataset.loaded) continue
            const height = node.getBoundingClientRect().height
            setPages((old) => old.map((p) => (p.before === cursor ? { ...p, entries: undefined, ready: false, height } : p)))
          }
        }
      },
      { root: host, rootMargin: '200% 0px' },
    )
    watcher.current = observer
    for (const child of el.children) observer.observe(child)
    const unsubscribe = bridge.onOlderPage((id, p) => {
      const request = pending.get(p.beforePos)
      if (id !== tab || !request || !matchesRange(range, p)) return
      const { read } = request
      const start = pageStart(p, p.beforePos)
      const saved = shown.current.find(page => page.before === read.before)?.older
      const overlap = saved !== undefined && start !== undefined && start < saved
      if (p.unavailable || (saved !== undefined && start === undefined)
        || (overlap && p.records.some(row => !Number.isSafeInteger(row._pos)))) return failed(p.beforePos)
      window.clearTimeout(request.timer)
      pending.delete(p.beforePos)
      if (!nearby.has(read.before)) return
      // The mirror and the server can return different row counts for the
      // same upper cursor. Finish the old interval before replacing its spacer.
      read.chunks.push(overlap ? p.records.filter(row => row._pos >= saved) : p.records)
      if (saved !== undefined && start !== undefined && start > saved) {
        return ask(start, read)
      }
      const entries = read.chunks.reverse().flat().filter(isChatStoredEntry)
      for (const entry of entries) trimHeavyToolResults(entry)
      const records = joinAnswers(entries)
      const older = saved ?? start
      const above = isAbove(el.querySelector(`[data-cursor="${read.before}"]`), host)
      setPages((old) =>
        old.map((page) => (page.before !== read.before ? page : { ...page, entries: records, failed: false, older, above })),
      )
    })
    const retry = (e: MouseEvent) => {
      if (e.target instanceof HTMLButtonElement && e.target.dataset.retry) ask(Number(e.target.dataset.retry))
    }
    el.addEventListener('click', retry)
    return () => {
      el.removeEventListener('click', retry)
      observer.disconnect()
      watcher.current = null
      for (const { timer } of pending.values()) window.clearTimeout(timer)
      unsubscribe()
    }
  }, [tab, before, range?.fromTs, range?.toTs])
  // A drawn page takes its real height at once. Only a page read for the first time
  // adds space above the reader. The browser holds the drawn rows below it, and so
  // keeps a wheel step going. At zero or over a spacer it has nothing to hold: there
  // the view moves by the height of the page.
  const drawn = useCallback((cursor: number) => {
    const el = root.current!
    const host = el.closest<HTMLElement>('.chat-panel')!
    const at = shown.current.findIndex((page) => page.before === cursor)
    const below = shown.current[at + 1]
    const held = host.scrollTop > 1 && (!below || below.ready)
    if (shown.current[at]?.height === UNREAD_PX && !held)
      arrival.current ??= { cursor, top: host.scrollTop, height: el.getBoundingClientRect().height }
    setPages((old) => {
      const updated: Page[] = old.map((page) => (page.before === cursor && page.entries ? { ...page, ready: true } : page))
      const older = old[0]?.before === cursor ? old[0].older : undefined
      if (older) updated.unshift({ before: older, height: UNREAD_PX })
      return updated
    })
  }, [])
  // Only the oldest page can introduce one new cursor. Leave in-flight
  // requests for all the other pages intact.
  useLayoutEffect(() => {
    const first = root.current?.firstElementChild
    if (first) watcher.current?.observe(first)
  }, [pages.length])
  useLayoutEffect(() => {
    const previous = arrival.current
    if (!previous || !pages.some((page) => page.before === previous.cursor && page.ready)) return
    arrival.current = null
    const el = root.current!
    const host = el.closest<HTMLElement>('.chat-panel')!
    host.scrollTop = previous.top + el.getBoundingClientRect().height - previous.height
  }, [pages])
  return (
    <div ref={root}>
      {pages.map((page) => (
        <div
          key={page.before}
          data-cursor={page.before}
          data-from={page.entries && page.older}
          data-loaded={page.entries ? 'yes' : undefined}
          data-failed={page.failed ? 'yes' : undefined}
          style={page.ready || page.failed ? undefined : reserved(page)}
        >
          {page.entries ? (
            <ArchiveContent results={results} entries={page.entries} tab={tab} cursor={page.before} ready={!!page.ready} above={!!page.above} onDrawn={drawn} />
          ) : (
            page.failed && (
              <button type="button" data-retry={page.before}>
                Retry loading history
              </button>
            )
          )}
        </div>
      ))}
    </div>
  )
}
