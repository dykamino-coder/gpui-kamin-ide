import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { HistoryRange } from '@kamin/bridge-contracts/history-range'
import { isChatStoredEntry } from '@kamin/bridge-client/transcript'
import { useBridge } from '../../hooks/useBridge'
import { trimHeavyToolResults } from '../../signals/heavy-tool-result'
import { buildToolResultMap, joinAnswers, toolUses, type ToolResultMap } from '@kamin/bridge-client/chat-view'
import { segmentIndexByTab } from '../../signals/all-segments'
import { leftRows } from '../../signals/compact-segments'
import { olderPageRequest, type OlderPage } from './older-page-request'
import { HistoryPageStatus } from './HistoryPageStatus'
import styles from './JsonlViewer.module.css'
import type { JsonlEntryData } from '../../types/jsonl'
import { useArchiveRows } from './archive-rows'
import { ArchiveContent } from './ArchiveContent'
import { closeSeams } from './page-seams'

type Page = {
  before: number
  /** Where the page before this one ends, once this one is read. */
  older?: number
  notice?: 'loading' | 'failed'
  height: number
  entries?: JsonlEntryData[]
  /** The reader is below the page. */
  above?: boolean
  /** All rows are drawn, so the page takes their height. */
  ready?: boolean
}
type Props = { resident?: JsonlEntryData; tab: string; before: number; range?: HistoryRange }

/** The first read reserves the status row via CSS. Evicted pages use their measured height. */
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
export function ArchivePages({ tab, before, range, resident }: Props) {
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
  const slices = useArchiveRows(pages, tab, left, results, resident)
  const shown = useRef(pages)
  shown.current = pages
  const arrival = useRef<{ cursor: number; top: number; height: number } | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const retry = useRef<(cursor: number) => void>(() => {})
  const watcher = useRef<IntersectionObserver | null>(null)
  useEffect(() => {
    const el = root.current!
    const host = el.closest<HTMLElement>('.chat-panel')!
    type Read = { before: number; chunks: JsonlEntryData[][] }
    const pending = new Map<number, { cancel: () => void; read: Read }>()
    const failed = (cursor: number) => {
      const request = pending.get(cursor)
      if (!request) return
      pending.delete(cursor)
      setPages((old) => old.map((p) => (p.before === request.read.before ? { ...p, notice: 'failed' } : p)))
    }
    const ask = (cursor: number, read: Read = { before: cursor, chunks: [] }) => {
      if (pending.has(cursor)) return
      if ([...pending.values()].some(item => item.read.before === read.before)) return
      const page = olderPageRequest(bridge, {
        tab, before: cursor, count: 64, range,
        current: () => nearby.has(read.before),
        failed: () => failed(cursor),
        received,
      })
      pending.set(cursor, { cancel: page.cancel, read })
      page.send()
    }
    // Ignore a late response after its spacer leaves the preload zone.
    const nearby = new Set<number>()
    retry.current = cursor => {
      if (!nearby.has(cursor)) return
      pending.get(cursor)?.cancel()
      pending.delete(cursor)
      setPages(old => old.map(p => p.before === cursor ? { ...p, notice: 'loading' } : p))
      ask(cursor)
    }
    const observer = new IntersectionObserver(
      (events) => {
        for (const event of events) {
          const node = event.target as HTMLElement
          const cursor = Number(node.dataset.cursor)
          if (event.isIntersecting) {
            nearby.add(cursor)
            if (!node.dataset.loaded && !node.dataset.notice) ask(cursor)
          } else {
            nearby.delete(cursor)
            for (const [key, request] of pending) {
              if (request.read.before !== cursor) continue
              request.cancel()
              pending.delete(key)
            }
            if (node.dataset.notice) {
              setPages(old => old.map(p => p.before === cursor ? { ...p, notice: undefined } : p))
            }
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
    function received(p: OlderPage) {
      const request = pending.get(p.beforePos)
      if (!request) return
      const { read } = request
      const start = p.nextPos
      const saved = shown.current.find(page => page.before === read.before)?.older
      const overlap = saved !== undefined && start !== undefined && start < saved
      if ((saved !== undefined && start === undefined)
        || (overlap && p.records.some(row => !Number.isSafeInteger(row._pos)))) return failed(p.beforePos)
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
      // The unread head only reserves a status row. Even at scrollTop zero
      // it must meet the resident rows with the end of this page. Padding
      // can put that head inside the viewport. Only a measured spacer can
      // be entered from either direction.
      const above = saved === undefined || isAbove(el.querySelector(`[data-cursor="${read.before}"]`), host)
      setPages((old) =>
        old.map((page) => (page.before !== read.before ? page : { ...page, entries: records, notice: undefined, older, above })),
      )
    }
    return () => {
      retry.current = () => {}
      observer.disconnect()
      watcher.current = null
      for (const request of pending.values()) request.cancel()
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
  useLayoutEffect(() => closeSeams(root.current!), [pages])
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
      {pages.map((page, i) => (
        <div
          key={page.before}
          data-cursor={page.before}
          data-from={page.entries && page.older}
          data-loaded={page.entries ? 'yes' : undefined}
          data-notice={page.notice}
          class={!page.ready && (page.height === UNREAD_PX || page.notice) ? styles.archiveHead : undefined}
          style={page.ready || (!page.entries && page.height === UNREAD_PX) ? undefined : reserved(page)}
        >
          {page.entries ? (
            <ArchiveContent {...slices[i]!} cursor={page.before} ready={!!page.ready} above={!!page.above} onDrawn={drawn} />
          ) : page.height === UNREAD_PX || page.notice ? (
            <HistoryPageStatus tab={tab} older failed={page.notice === 'failed'} retry={() => retry.current(page.before)} />
          ) : null}
        </div>
      ))}
    </div>
  )
}
