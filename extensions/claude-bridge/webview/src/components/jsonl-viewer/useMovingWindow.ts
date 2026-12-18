import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { captureAnchor, restoreAnchor, rowKey, type ScrollAnchor } from './scroll-anchor'
import type { DrawableWindow } from './render-window'
import { tabScrollMemory } from '../../signals/scroll-memory'

// Rich Markdown rows can each contain hundreds of layout objects. Bound the
// batch independently of the page payload so one shift does less layout work.
export const MAX_DRAWN_ROWS = 16
// Half-window overlap keeps the visible rows mounted during a boundary shift.
export function useMovingWindow(tab: string | null, view: string, generation: number) {
  const [revision, update] = useState(0)
  const container = useRef<HTMLDivElement | null>(null)
  const endKey = useRef<string | null>(null)
  const remembered = tab ? tabScrollMemory.get(tab) : undefined
  const anchor = useRef<ScrollAnchor | null>(remembered && !remembered.atBottom ? remembered.anchor ?? null : null)
  const state = useRef<{ rows: readonly unknown[]; win: DrawableWindow<unknown>; end: number } | undefined>(undefined)
  const shifting = useRef(false)
  const previous = useRef({ tab, view, generation })
  if (previous.current.tab !== tab || previous.current.view !== view || previous.current.generation !== generation) {
    const switchedTab = previous.current.tab !== tab
    previous.current = { tab, view, generation }
    endKey.current = null
    const saved = switchedTab && tab ? tabScrollMemory.get(tab) : undefined
    anchor.current = saved && !saved.atBottom ? saved.anchor ?? null : null
  }
  const host = () => container.current?.closest('.chat-panel') as HTMLElement | null
  function preserve(): void {
    const h = host()
    if (h && container.current) anchor.current = captureAnchor(h, container.current)
    const s = state.current
    const last = s?.win.drawn.at(-1)
    if (s && last) endKey.current = rowKey(s.rows[last.index])
  }
  function shift(direction: 'older' | 'newer'): boolean {
    if (shifting.current) return true
    const s = state.current
    if (!s || (direction === 'older' ? s.win.start <= 0 : s.end >= s.rows.length)) return false
    preserve()
    const middle = s.win.drawn[Math.floor(s.win.drawn.length / 2)]
    const end = direction === 'older' ? (middle?.index ?? s.win.start) + 1 : Math.min(s.rows.length, s.end + MAX_DRAWN_ROWS / 2)
    // Keep the explicit boundary until render consumes the preserved anchor.
    // A null key here would mistake a shift to the tail for a missing row and
    // restore the older anchor window instead.
    endKey.current = rowKey(s.rows[end - 1])
    shifting.current = true
    update(n => n + 1)
    return true
  }
  function reset(): void {
    endKey.current = null
    anchor.current = null
    update(n => n + 1)
  }
  function end(rows: readonly unknown[]): number {
    if (!endKey.current && !anchor.current) return rows.length
    const index = endKey.current ? rows.findIndex(e => rowKey(e) === endKey.current) : -1
    if (index >= 0) return index + 1
    // A projection can fold the end row into a steps/tool group. Keep the
    // visible anchor in that case, rather than jumping to the newest page.
    const i = anchor.current ? rows.findIndex(e => rowKey(e) === anchor.current!.key) : -1
    return i >= 0 ? Math.min(rows.length, i + MAX_DRAWN_ROWS / 2) : rows.length
  }
  useLayoutEffect(() => {
    shifting.current = false
    const h = host()
    if (h && container.current && anchor.current) restoreAnchor(h, container.current, anchor.current)
    anchor.current = null
  })
  return {
    container, preserve, shift, reset, end, revision,
    record: (rows: readonly unknown[], win: DrawableWindow<unknown>, end: number) => {
      state.current = { rows, win, end }
      // Persist a fallback chosen from the anchor before layout consumes it.
      // At the live tail the boundary stays open so new rows can follow.
      if (anchor.current) endKey.current = end < rows.length ? rowKey(rows[end - 1]) : null
    },
    get hasNewer() { const s = state.current; return !!s && s.end < s.rows.length },
  }
}
