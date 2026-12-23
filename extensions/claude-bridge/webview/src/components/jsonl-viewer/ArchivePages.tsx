import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { matchesRange, type HistoryRange } from '@kamin/bridge-contracts/history-range'
import { isChatStoredEntry } from '@kamin/bridge-client/transcript'
import { useBridge } from '../../hooks/useBridge'
import { buildToolResultMap } from '../../lib/tool-result-cache'
import { trimHeavyToolResults } from '../../signals/heavy-tool-result'
import { foldAssistantEntries } from '../../signals/merge-assistant'
import { showSystemLines } from '../../signals/turn-steps'
import { displaySegments } from '../../signals/compact-segments'
import type { JsonlEntryData } from '../../types/jsonl'
import { rowKey } from './scroll-anchor'
import { archiveModel } from './derived-cache'
import { displayRows } from './display-rows'
import { JsonlEntry } from './JsonlEntry'
import { turnBoundaryContext } from './turn-boundary-context'
import styles from './JsonlViewer.module.css'

type Page = { before: number; failed?: boolean; height: number; entries?: JsonlEntryData[] }
type Props = { tab: string; before: number; range?: HistoryRange }

// Once the signal store reaches its memory ceiling, continue walking disk
// cursors. Retain measured space and cursors only for distant pages. The live
// store stays intact, so returning to the running turn needs no replay.
export function ArchivePages({ tab, before, range }: Props) {
  const bridge = useBridge()
  const [pages, setPages] = useState<Page[]>(() => [{ before, height: 1 }])
  const arrival = useRef<{ top: number; height: number } | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const watcher = useRef<IntersectionObserver | null>(null)
  useEffect(() => {
    const el = root.current!
    const host = el.closest<HTMLElement>('.chat-panel')!
    let frontier: number | undefined = before
    const pending = new Map<number, number>()
    const failed = (cursor: number) => {
      // A synchronous send failure must not let its timer cancel a later retry.
      window.clearTimeout(pending.get(cursor))
      pending.delete(cursor)
      setPages((old) => old.map((p) => (p.before === cursor ? { ...p, failed: true } : p)))
    }
    const ask = (cursor: number) => {
      if (pending.has(cursor)) return
      pending.set(
        cursor,
        window.setTimeout(() => failed(cursor), 15000),
      )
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
            setPages((old) => old.map((p) => (p.before === cursor ? { ...p, entries: undefined, height } : p)))
          }
        }
      },
      { root: host, rootMargin: '650px 0px' },
    )
    watcher.current = observer
    for (const child of el.children) observer.observe(child)
    const unsubscribe = bridge.onOlderPage((id, p) => {
      if (id !== tab || !pending.has(p.beforePos) || !matchesRange(range, p)) return
      window.clearTimeout(pending.get(p.beforePos))
      pending.delete(p.beforePos)
      if (!nearby.has(p.beforePos)) return
      if (p.unavailable) {
        failed(p.beforePos)
        return
      }
      const entries = p.records.filter(isChatStoredEntry)
      for (const entry of entries) trimHeavyToolResults(entry)
      const records = foldAssistantEntries(entries)
      // Offline mirror reads can omit nextPos. Their first raw byte offset
      // is authoritative even if filtering drops the entire page.
      const nextPos = p.nextPos ?? p.records[0]?._pos
      // Only a new page adds space above the reader. Re-entering a measured
      // spacer must not push the viewport back out and retrigger its eviction.
      if (p.beforePos === frontier) {
        arrival.current ??= { top: host.scrollTop, height: el.getBoundingClientRect().height }
        frontier = typeof nextPos === 'number' && nextPos > 0 && nextPos < p.beforePos ? nextPos : undefined
      }
      setPages((old) => {
        const updated: Page[] = old.map((page) =>
          page.before !== p.beforePos ? page : { ...page, entries: records, failed: false },
        )
        if (old[0]?.before === p.beforePos && typeof nextPos === 'number' && nextPos > 0 && nextPos < p.beforePos)
          updated.unshift({ before: nextPos, height: 1 })
        return updated
      })
    })
    const retry = (e: MouseEvent) => {
      if (e.target instanceof HTMLButtonElement && e.target.dataset.retry) ask(Number(e.target.dataset.retry))
    }
    el.addEventListener('click', retry)
    return () => {
      el.removeEventListener('click', retry)
      observer.disconnect()
      watcher.current = null
      for (const timer of pending.values()) window.clearTimeout(timer)
      unsubscribe()
    }
  }, [tab, before, range?.fromTs, range?.toTs])
  // Only the oldest page can introduce one new cursor. Leave in-flight
  // requests for all the other pages intact.
  useLayoutEffect(() => {
    const first = root.current?.firstElementChild
    if (first) watcher.current?.observe(first)
  }, [pages.length])
  useLayoutEffect(() => {
    const previous = arrival.current
    if (!previous) return
    arrival.current = null
    const el = root.current!
    const host = el.closest<HTMLElement>('.chat-panel')!
    host.scrollTop = previous.top + el.getBoundingClientRect().height - previous.height
  }, [pages])
  return (
    <div ref={root} style="overflow-anchor:none">
      {pages.map((page) => (
        <div
          key={page.before}
          data-cursor={page.before}
          data-loaded={page.entries ? 'yes' : undefined}
          data-failed={page.failed ? 'yes' : undefined}
          style={page.entries || page.failed ? undefined : { height: page.height }}
        >
          {page.entries ? (
            <ArchiveContent entries={page.entries} tab={tab} />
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

function ArchiveContent({ tab, entries }: { tab: string; entries: JsonlEntryData[] }) {
  const segments = displaySegments.value
  const endOf = (timestamp?: string) => {
    if (!timestamp || !segments.length || segments[0]?.resident) return undefined
    return segments.find((seg) => !seg.toTs || timestamp < seg.toTs)?.toTs
  }
  const inline = showSystemLines.value
  const { rows, tools } = useMemo(() => {
    const tools = buildToolResultMap(entries)
    const model = archiveModel(entries, tools)
    const { rows } = displayRows(model, entries, undefined, false, { ...turnBoundaryContext(tab), showSystemLines: inline })
    return { rows, tools }
  }, [entries, tab, inline])
  return (
    <>
      {rows.map((entry, index) => (
        <div
          key={rowKey(entry) ?? index}
          class={styles.liveEntry}
          data-history-end={endOf(entry.timestamp)}
          data-row-key={rowKey(entry) ?? undefined}
        >
          <JsonlEntry entry={entry} toolResults={tools} />
        </div>
      ))}
    </>
  )
}
