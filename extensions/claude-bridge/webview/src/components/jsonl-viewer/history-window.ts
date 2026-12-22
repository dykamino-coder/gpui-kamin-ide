import { signal } from '@preact/signals'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { tabScrollMemory } from '../../signals/scroll-memory'
import type { JsonlEntryData } from '../../types/jsonl'
import { restoreAnchor, rowKey, type ScrollAnchor, type ScrollReader } from './scroll-anchor'

export const readingSegment = signal<{ tab: string; toTs: string } | null>(null)
const ESTIMATE = 80
const OVERSCAN = 32
export const MOUNT_LIMIT = 112

// The fetch window can grow while the mounted window slides both ways.
// Keep the first visible message surrounded by overscan, even after prepend.
export function windowEnd(total: number, cap: number, index: number) {
  if (index < 0 || cap <= MOUNT_LIMIT) return total
  return Math.min(total, Math.max(total - cap + MOUNT_LIMIT, index + MOUNT_LIMIT - OVERSCAN))
}

export function useHistoryWindow(
  ref: { current: HTMLDivElement | null },
  reader: { current: ScrollReader | null },
  tab: string,
  view: string,
  rows: JsonlEntryData[],
  cap: number,
  atBottom: boolean,
) {
  const scope = JSON.stringify([tab, view])
  const [cursor, setCursor] = useState<{ scope: string; key: string | null; index: number } | null>(null)
  const anchor = useRef<ScrollAnchor | null>(null)
  const saved = tabScrollMemory.get(tab)
  const key = (cursor?.scope === scope && cursor.key) || saved?.anchor?.key
  const index =
    atBottom || cap <= MOUNT_LIMIT
      ? -1
      : key
        ? cursor?.scope === scope && rows[cursor.index] && rowKey(rows[cursor.index]) === key
          ? cursor.index
          : rows.findIndex((e) => rowKey(e) === key)
        : cursor?.scope === scope
          ? cursor.index
          : -1
  const end = windowEnd(rows.length, cap, index)
  const latest = useRef({ rows, cap, end })
  latest.current = { rows, cap, end }

  useLayoutEffect(() => {
    const container = ref.current
    const host = container?.closest<HTMLElement>('.chat-panel')
    if (!host || !container) return
    anchor.current = null
    readingSegment.value = null
    reader.current = (sample, pinned) => {
      const { rows, cap, end } = latest.current
      if (pinned) {
        anchor.current = null
        readingSegment.value = null
        setCursor(null)
        return
      }
      const hit = sample && sample.anchor.offset < host.clientHeight ? sample : null
      anchor.current = hit?.anchor ?? null
      if (hit?.historyEnd != null && readingSegment.peek()?.toTs !== hit.historyEnd)
        readingSegment.value = { tab, toTs: hit.historyEnd }
      // Detached archive pages have their own window. Their rows have no
      // live index, so keep the live window parked while reading them.
      if (cap <= MOUNT_LIMIT || (hit && hit.index == null)) return
      let i = hit?.index ?? -1
      if (i < 0) {
        const top = host.getBoundingClientRect().top
        // A scrollbar jump can land completely in a spacer.
        const first = container.querySelector<HTMLElement>('[data-window-start]')
        const last = container.querySelector<HTMLElement>('[data-window-end]')
        if (first && first.getBoundingClientRect().bottom > top)
          i = Number(first.dataset.windowStart) - Math.ceil((first.getBoundingClientRect().bottom - top) / ESTIMATE)
        else if (last) i = end + Math.floor((top - last.getBoundingClientRect().top) / ESTIMATE)
        else return
      }
      i = Math.max(0, Math.min(rows.length - 1, i))
      const target = windowEnd(rows.length, cap, i)
      if (
        Math.abs(target - end) >= OVERSCAN / 2 ||
        (target !== end && (target === rows.length || i <= rows.length - cap + OVERSCAN))
      )
        setCursor({ scope, key: rowKey(rows[i]), index: i })
    }
    return () => {
      reader.current = null
      readingSegment.value = null
    }
  }, [scope])

  useLayoutEffect(() => {
    const place = saved?.anchor ?? anchor.current
    if (atBottom || !place) return
    const el = ref.current
    const host = el?.closest<HTMLElement>('.chat-panel')
    if (!el || !host || !restoreAnchor(host, el, place)) return
    // Off-screen rows first use intrinsic heights. Re-anchor after Chromium
    // measures the newly visible rows, unless the reader has moved again.
    let frame = 0
    const settle = () => {
      restoreAnchor(host, el, place)
    }
    const cancel = () => cancelAnimationFrame(frame)
    const input = ['wheel', 'pointerdown', 'touchmove', 'keydown']
    for (const name of input) host.addEventListener(name, cancel, { passive: true })
    frame = requestAnimationFrame(() => {
      settle()
      frame = requestAnimationFrame(settle)
    })
    return () => {
      cancel()
      for (const name of input) host.removeEventListener(name, cancel)
    }
  }, [end, scope, cap, atBottom, rows.length])

  return {
    end,
    limit: Math.min(cap, MOUNT_LIMIT),
    top: (start: number) => Math.max(0, start - Math.max(0, rows.length - cap)) * ESTIMATE,
    bottom: (rows.length - end) * ESTIMATE,
  }
}
