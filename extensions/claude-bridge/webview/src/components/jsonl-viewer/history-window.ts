import { signal } from '@preact/signals'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { gapOf } from '../../signals/history-gaps'
import { placeOnTheWay } from '../../signals/restored-places'
import { rememberScroll, tabScrollMemory } from '../../signals/scroll-memory'
import type { JsonlEntryData } from '../../types/jsonl'
import { captureAnchor, drawnPlace, restoreAnchor, rowKey, type RowEl, type ScrollAnchor, type ScrollReader, underBreak } from './scroll-anchor'

export const readingSegment = signal<{ tab: string; toTs: string } | null>(null)
const ESTIMATE = 80
const MIN_ROWS = 48
export const MOUNT_LIMIT = 112

// Three screens of estimated rows with headroom for short messages.
// A larger fetched history should not mount more rich markdown on a small screen.
export function mountedRows(height: number): number {
  return Math.min(MOUNT_LIMIT, Math.max(MIN_ROWS, Math.ceil(height / ESTIMATE) * 3))
}

function overscan(limit: number) {
  return Math.floor(limit / 3)
}

// The fetch window can grow while the mounted window slides both ways.
// Keep the first visible message surrounded by overscan, even after prepend.
export function windowEnd(total: number, cap: number, index: number, limit = MOUNT_LIMIT) {
  if (index < 0 || cap <= limit) return total
  return Math.min(total, Math.max(total - cap + limit, index + limit - overscan(limit)))
}

/** The key of the reader's row. An older page can rename a folded turn: then that of a row below it. */
function placeIn(rows: readonly JsonlEntryData[], anchor: ScrollAnchor | null | undefined): string | undefined {
  if (!anchor?.below?.length) return anchor?.key
  const keys = new Set(rows.map(rowKey))
  return [anchor, ...anchor.below].find(({ key }) => keys.has(key))?.key ?? anchor.key
}

export function useHistoryWindow(
  ref: { current: HTMLDivElement | null },
  reader: { current: ScrollReader | null },
  tab: string,
  view: string,
  rows: JsonlEntryData[],
  cap: number,
  atBottom: boolean,
  leadingPage = false,
) {
  const previousLeading = useRef(leadingPage)
  const scope = JSON.stringify([tab, view])
  const [limit, setLimit] = useState(MIN_ROWS)
  const needsWindow = cap > MIN_ROWS
  useLayoutEffect(() => {
    if (!needsWindow || typeof ResizeObserver === 'undefined') return
    const host = ref.current?.closest<HTMLElement>('.chat-panel')
    if (!host) return
    const observer = new ResizeObserver(([box]) => {
      if (box) setLimit(mountedRows(box.contentRect.height))
    })
    observer.observe(host)
    return () => observer.disconnect()
  }, [scope, needsWindow])
  const [cursor, setCursor] = useState<{ scope: string; key: string | null; index: number } | null>(null)
  const anchor = useRef<ScrollAnchor | null>(null)
  const anchorRow = useRef<WeakRef<RowEl> | null>(null)
  const landing = useRef(false)
  const saved = tabScrollMemory.get(tab)
  const readingGap = useRef<{ scope: string; key: string; index: number } | null>(null)
  const gap = !atBottom && readingGap.current?.scope === scope ? readingGap.current : null
  // When the break closes, the first recovered row takes its slot. Falling
  // back to the next saved key would skip the whole final page.
  const successor = gap && !rows.some(row => rowKey(row) === gap.key) ? rowKey(rows[gap.index] ?? {}) : null
  const key = successor ?? gap?.key ?? ((cursor?.scope === scope && cursor.key) || placeIn(rows, saved?.anchor))
  useLayoutEffect(() => {
    if (!successor || !gap || !anchor.current) return
    const place = { key: successor, offset: anchor.current.offset }
    anchor.current = place
    readingGap.current = null
    setCursor({ scope, key: successor, index: gap.index })
    const host = ref.current?.closest<HTMLElement>('.chat-panel')
    if (host) rememberScroll(tab, { atBottom: false, scrollTop: host.scrollTop, anchor: place })
  }, [successor, scope])
  const index =
    atBottom || cap <= limit
      ? -1
      : key
        ? cursor?.scope === scope && rows[cursor.index] && rowKey(rows[cursor.index]) === key
          ? cursor.index
          : rows.findIndex((e) => rowKey(e) === key)
        : cursor?.scope === scope
          ? cursor.index
          : -1
  const total = rows.length
  // The row being read may not be a live one: it is on an archive page, or its key
  // changed as an older page brought an earlier step of its fold. The window then
  // stays where the reader last was in it: at that row, or as far from the end.
  const live = useRef<{ scope: string; key: string | null; fromEnd: number } | null>(null)
  if (atBottom || live.current?.scope !== scope) live.current = null
  let at = index
  // Without rows there is no place in them: it waits for the ones that come.
  if (at < 0 && live.current && cap > limit && total) {
    const { key: last, fromEnd } = live.current
    at = rows.findIndex((e) => rowKey(e) === last)
    if (at < 0) at = Math.max(0, total - fromEnd)
  }
  if (at >= 0) live.current = { scope, key: rowKey(rows[at]), fromEnd: total - at }
  const end = windowEnd(total, cap, at, limit)
  // The effects below outlive the render that made them. They read the rows
  // here: a closure over `rows` would keep a list the chat has let go of.
  const latest = useRef({ rows, cap, end, limit })
  latest.current = { rows, cap, end, limit }

  useLayoutEffect(() => {
    const container = ref.current
    const host = container?.closest<HTMLElement>('.chat-panel')
    if (!host || !container) return
    anchor.current = null
    landing.current = false
    readingSegment.value = null
    reader.current = (sample, pinned) => {
      const { rows, cap, end, limit } = latest.current
      landing.current = false
      readingGap.current = null
      if (pinned) {
        anchor.current = null
        readingSegment.value = null
        setCursor(null)
        return
      }
      const hit = sample && sample.anchor.offset < host.clientHeight ? sample : null
      let under: ScrollAnchor | undefined
      if (hit?.index != null && rows[hit.index] && gapOf(rows[hit.index]!)) {
        // A break is read from the side the reader comes from; from the end when nothing says it.
        const last = placeIn(rows, anchor.current ?? tabScrollMemory.get(tab)?.anchor)
        if (!last || rows.findIndex(row => rowKey(row) === last) > hit.index) under = underBreak(hit.anchor)
        if (!under) readingGap.current = { scope, key: hit.anchor.key, index: hit.index }
      }
      anchor.current = under ?? hit?.anchor ?? null
      anchorRow.current = hit && !under ? new WeakRef(hit.row) : null
      if (hit?.historyEnd != null && readingSegment.peek()?.toTs !== hit.historyEnd)
        readingSegment.value = { tab, toTs: hit.historyEnd }
      // Detached archive pages have their own window. Their rows have no
      // live index, so keep the live window parked while reading them.
      if (cap <= limit || (hit && hit.index == null)) return under
      let i = hit?.index == null ? -1 : hit.index + Number(!!under)
      if (i < 0) {
        const top = host.getBoundingClientRect().top
        // A scrollbar jump can land completely in a spacer.
        const first = container.querySelector<HTMLElement>('[data-window-start]')
        const last = container.querySelector<HTMLElement>('[data-window-end]')
        if (first && first.getBoundingClientRect().bottom > top)
          i = Number(first.dataset.windowStart) - Math.ceil((first.getBoundingClientRect().bottom - top) / ESTIMATE)
        else if (last) i = end + Math.floor((top - last.getBoundingClientRect().top) / ESTIMATE)
        else return under
        landing.current = true
      }
      i = Math.max(0, Math.min(rows.length - 1, i))
      const target = windowEnd(rows.length, cap, i, limit)
      if (
        Math.abs(target - end) >= overscan(limit) / 2 ||
        (target !== end && (target === rows.length || i <= rows.length - cap + overscan(limit)))
      )
        setCursor({ scope, key: rowKey(rows[i]), index: i })
      return under
    }
    return () => {
      // The chat comes back at its saved place. The last one in the live rows can be another:
      // the reader went on into the archive pages, or was elsewhere since.
      setCursor(null)
      readingGap.current = null
      reader.current = null
      readingSegment.value = null
    }
  }, [scope])

  useLayoutEffect(() => {
    const changed = previousLeading.current !== leadingPage
    previousLeading.current = leadingPage
    if (atBottom) return
    const el = ref.current
    const host = el?.closest<HTMLElement>('.chat-panel')
    if (!el || !host) return
    // A prepend can invalidate the anchor and leave the viewport wholly
    // inside the leading spacer at zero. Chromium emits no scroll event
    // there. Reposition only the live window, never an older archive page.
    // A chat that still reads its reader's row has no reader at zero: a row
    // taken here would replace the place that is on its way.
    const recoverTop = () => {
      if (placeOnTheWay(tab)) return
      if (host.scrollTop > 1 || !el.firstElementChild?.hasAttribute('data-window-start')) return
      const first = Math.max(0, total - cap)
      if (end <= windowEnd(total, cap, first, limit)) return
      landing.current = true
      anchor.current = null
      setCursor({ scope, key: rowKey(latest.current.rows[first]), index: first })
    }
    // A jump into a spacer can leave scrollTop unchanged at zero after
    // mounting. There is no second scroll event to record the real row.
    if (landing.current) {
      landing.current = false
      const hit = captureAnchor(host, el)
      if (hit && hit.anchor.offset < host.clientHeight) {
        const place = reader.current?.(hit, false) ?? hit.anchor
        rememberScroll(tab, { scrollTop: host.scrollTop, atBottom: false, anchor: place })
      } else recoverTop()
      return
    }
    const place = anchor.current ?? saved?.anchor
    const row = place && drawnPlace(el, place)?.row
    if (!place || !row) return recoverTop()
    // While the row being read stays in the page the browser holds it, and keeps
    // a wheel step going. At zero or when the leading status row comes or goes, restore it here.
    const held = !changed && anchorRow.current?.deref() === row && host.scrollTop > 1
    if (!held) restoreAnchor(host, el, place)
    // Off-screen rows first use intrinsic heights. Re-anchor after Chromium
    // measures the newly visible rows, unless the reader has moved again.
    let frame = 0
    const settle = () => {
      restoreAnchor(host, el, anchor.current ?? place)
    }
    const cancel = () => cancelAnimationFrame(frame)
    const input = ['wheel', 'pointerdown', 'touchmove', 'keydown']
    for (const name of input) host.addEventListener(name, cancel, { passive: true })
    frame = requestAnimationFrame(() => {
      if (!held) settle()
      frame = requestAnimationFrame(settle)
    })
    return () => {
      cancel()
      for (const name of input) host.removeEventListener(name, cancel)
    }
  }, [end, scope, cap, limit, atBottom, total, successor, leadingPage])

  return {
    end,
    limit: Math.min(cap, limit),
    top: (start: number) => Math.max(0, start - Math.max(0, total - cap)) * ESTIMATE,
    bottom: (total - end) * ESTIMATE,
  }
}
