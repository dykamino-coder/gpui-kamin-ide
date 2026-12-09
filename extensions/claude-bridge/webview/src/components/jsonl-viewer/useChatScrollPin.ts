// Auto-scroll-to-bottom + tab-switch scroll memory for the JSONL chat viewer.
//
// Behaviour:
//   - On mount + tab switch: restore the saved scroll position (or anchor to
//     bottom for fresh tabs). `stick` is derived from the ACTUAL landed
//     position, never trusted blindly — this fixes the "physically at bottom
//     but pin stuck false" desync where a clamped restore left the pill up and
//     killed autoscroll.
//   - On new entries OR streaming text growth: snap to bottom only while
//     `stick` holds — never yank the user away mid-scroll.
//   - On user scroll-up: release `stick`; re-stick when the user lands back at
//     the bottom.
//
// Growth detection uses a MutationObserver, NOT a ResizeObserver: the inner
// `.container` is `flex:1` inside the scrolling `.chat-panel`, so its border-box
// is clamped to the panel height and never changes when entries are appended —
// a ResizeObserver on it would never fire (verified live). MutationObserver
// catches both new nodes (childList) and word-by-word streaming (characterData).

import { useEffect, useRef } from 'preact/hooks'
import { activeTabId } from '../../signals/tabs'
import { chatAtBottom } from '../../signals/ui'
import { rememberScroll, tabScrollMemory } from '../../signals/scroll-memory'
import { captureAnchor, restoreAnchor } from './scroll-anchor'

// Distance (px) from the bottom still counted as "at bottom".
const AT_BOTTOM_PX = 80
// How long after a wheel/key/touch input a scroll-up counts as the reader's.
const USER_INTENT_MS = 600
const UP_KEYS = new Set(['ArrowUp', 'PageUp', 'Home'])
// Distance (px) from the top that triggers auto-loading older messages — so the
// user just scrolls up instead of clicking a "show earlier" button.
export const NEAR_TOP_PX = 400

export interface ScrollPinHandle {
  containerRef: { current: HTMLDivElement | null }
  /** Scroll the chat surface to the bottom (manual override — re-arms stick). */
  scrollToBottom: () => void
}

export function useChatScrollPin(
  currentTabId: string | undefined,
  entries: ReadonlyArray<unknown>,
  onNearTop?: () => void,
  /** Which conversation segment of the tab is shown; '' when the caller has none. */
  viewKey = '',
): ScrollPinHandle {
  const onNearTopRef = useRef(onNearTop)
  onNearTopRef.current = onNearTop
  const entriesLength = entries.length
  const containerRef = useRef<HTMLDivElement | null>(null)
  // Whether the view should follow the bottom as content grows.
  const stickRef = useRef<boolean>(true)
  const restoringRef = useRef<boolean>(false)
  const prevTopRef = useRef<number>(0)
  // Coalesces the many snap requests a streaming burst fires into one rAF pass.
  const pendingSnapRef = useRef<boolean>(false)
  // Keeps the active-tab id available to the once-attached scroll handler.
  const tabRef = useRef<string | null>(currentTabId ?? null)
  tabRef.current = currentTabId ?? null

  // The real scroll surface is the stable `.chat-panel` wrapper (overflow-y:auto).
  // The inner `.container` has no overflow, so scrollTop on it is a no-op.
  function host(): HTMLElement | null {
    const c = containerRef.current
    if (!c) return null
    return (c.closest('.chat-panel') as HTMLElement | null) ?? c
  }

  function distFromBottom(el: HTMLElement): number {
    return el.scrollHeight - el.scrollTop - el.clientHeight
  }

  function snap(): void {
    const el = host()
    if (!el || !stickRef.current) return
    el.scrollTop = el.scrollHeight
    // Record the landed position before the asynchronous scroll event. A
    // boolean "ignore next scroll" guard outlives no-op snaps (no event is
    // emitted), then swallows the reader's first upward scroll instead.
    prevTopRef.current = el.scrollTop
  }

  // Two rAFs: the first lands the scroll, the second re-snaps after any late
  // layout (content-visibility entries measure their real height only once
  // near the viewport, so the first snap can stop a few px short).
  function requestSnap(): void {
    if (pendingSnapRef.current) return
    pendingSnapRef.current = true
    const tab = tabRef.current
    requestAnimationFrame(() => {
      pendingSnapRef.current = false
      if (tab !== tabRef.current) return
      snap()
      requestAnimationFrame(() => { if (tab === tabRef.current) snap() })
    })
  }

  // Tab switch — restore saved offset, then derive `stick` from where we
  // actually landed (not from the stale saved flag). A chat switch replaces
  // the whole document, which mounts before the chat's rows replay: a place
  // above the end waits for the rows, or it would land on an empty chat, count
  // as "at the bottom" and follow the end once the rows came in.
  const hasEntries = entriesLength > 0
  useEffect(() => {
    if (!currentTabId) return
    let cancelled = false
    const saved = tabScrollMemory.get(currentTabId)
    if (saved && !saved.atBottom && !hasEntries) return
    restoringRef.current = true
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (cancelled || tabRef.current !== currentTabId) return
        const el = host()
        if (!el) { restoringRef.current = false; return }
        if (saved && !saved.atBottom) {
          // The row the reader was on, at the same offset (the viewer drew a
          // window that contains it). Only when that row is gone does the pixel
          // offset stand in — clamped, the tab may have shrunk since the save.
          const container = containerRef.current
          if (!(saved.anchor && container && restoreAnchor(el, container, saved.anchor))) {
            el.scrollTop = Math.max(0, Math.min(saved.scrollTop, el.scrollHeight - el.clientHeight))
          }
        } else {
          el.scrollTop = el.scrollHeight
        }
        const atBottom = distFromBottom(el) < AT_BOTTOM_PX
        stickRef.current = atBottom
        chatAtBottom.value = atBottom
        prevTopRef.current = el.scrollTop
        requestAnimationFrame(() => { if (!cancelled) restoringRef.current = false })
      })
    })
    return () => { cancelled = true }
  }, [currentTabId, hasEntries])

  // Another conversation segment of the SAME tab was opened: it starts at its
  // end and follows it, whatever the reader did in the segment they left. The
  // tab did not change, so nothing above re-derives the pin — a scroll-up in a
  // past segment used to leave Current unpinned, no longer following new
  // messages. A tab switch is the restore effect's business, not this one's.
  const viewRef = useRef({ tab: currentTabId, key: viewKey })
  useEffect(() => {
    const prev = viewRef.current
    viewRef.current = { tab: currentTabId, key: viewKey }
    if (prev.tab !== currentTabId || prev.key === viewKey) return
    stickRef.current = true
    chatAtBottom.value = true
    requestSnap()
  }, [currentTabId, viewKey])

  // New entries arrived OR a streaming entry was replaced in place — snap if
  // sticking. Depends on the array REFERENCE (in-place replacements keep length
  // constant but slice the array).
  useEffect(() => {
    if (stickRef.current) requestSnap()
  }, [entries])

  // Scroll handling + growth observation, wired to the stable scroll host.
  useEffect(() => {
    const h = host()
    if (!h) return
    // The reader's own upward scroll (wheel, keys, scrollbar drag, touch) is
    // told apart from layout jitter by the input that preceded it.
    let upIntentAt = -Infinity
    let dragging = false
    const intendsUp = (): boolean => dragging || performance.now() - upIntentAt < USER_INTENT_MS
    const markUp = (): void => { upIntentAt = performance.now() }
    function onWheel(e: WheelEvent): void { if (e.deltaY < 0) markUp() }
    function onKey(e: KeyboardEvent): void { if (UP_KEYS.has(e.key) || (e.key === ' ' && e.shiftKey)) markUp() }
    // Only a press on the scroll surface itself (its scrollbar), not on a row.
    function onPointerDown(e: PointerEvent): void { if (e.target === h) dragging = true }
    function onPointerUp(): void { dragging = false }
    function onTouchMove(): void { markUp() }
    function onScroll(): void {
      if (!h) return
      const top = h.scrollTop
      const movedUp = top < prevTopRef.current - 1
      const movedDown = top > prevTopRef.current + 1
      const atBottom = distFromBottom(h) < AT_BOTTOM_PX
      // A scroll-up without the reader's input releases stick ONLY once it
      // leaves the bottom band. Async content growth (a widget's shadow-DOM
      // render, an image load) makes the browser nudge scrollTop up by a few
      // px, which read as "moved up" and dropped stick — so the Scroll-down pill
      // appeared with the bar visually pinned to the bottom. Treating the whole
      // AT_BOTTOM_PX band as "bottom" keeps stick armed through that jitter.
      // The reader's own scroll-up releases it at once, even by 30px inside the
      // band (BR-16: the next streamed word snapped them back down), and only
      // their scroll back down into the band — or to the very end — re-arms it.
      if (movedUp && (intendsUp() || !atBottom)) stickRef.current = false
      else if (atBottom && (stickRef.current || movedDown || distFromBottom(h) <= 1)) stickRef.current = true
      chatAtBottom.value = stickRef.current
      prevTopRef.current = top
      if (restoringRef.current) return
      // Scrolled near the top → auto-load the next chunk of older messages
      // (replaces the "show earlier" button — plain scrolling is enough).
      if (movedUp && top < NEAR_TOP_PX) {
        onNearTopRef.current?.()
      }
      const id = tabRef.current
      if (id) {
        const rows = containerRef.current
        const anchor = !stickRef.current && rows ? captureAnchor(h, rows) : null
        rememberScroll(id, { scrollTop: top, atBottom: stickRef.current, anchor })
      }
    }
    h.addEventListener('scroll', onScroll, { passive: true })
    h.addEventListener('wheel', onWheel, { passive: true })
    h.addEventListener('keydown', onKey)
    h.addEventListener('pointerdown', onPointerDown)
    h.addEventListener('touchmove', onTouchMove, { passive: true })
    // The drag ends wherever the button is released.
    const doc = h.ownerDocument as Document | undefined
    doc?.addEventListener('pointerup', onPointerUp)
    doc?.addEventListener('pointercancel', onPointerUp)

    // Growth detector (see file header on why RO can't be used here).
    const target = containerRef.current
    let mo: MutationObserver | null = null
    if (target && typeof MutationObserver !== 'undefined') {
      mo = new MutationObserver(() => {
        // Chromium keeps the visible row anchored while older rows prepend.
        // Manual scrollHeight deltas fight native anchoring and use estimated
        // content-visibility heights, moving the reader after layout.
        if (stickRef.current && !restoringRef.current) requestSnap()
      })
      mo.observe(target, { childList: true, subtree: true, characterData: true })
    }

    /** Jump to the end.
     *
     *  `onlyIfPinned` is for callers that fire on their own schedule rather than
     *  on a user's click — a finishing replay, above all. Without it, scrolling
     *  up DURING the initial load ended with the reader thrown back to the
     *  bottom the moment replay-complete arrived: the pin had been correctly
     *  released by the scroll, and this re-armed it regardless. The pill stays
     *  unconditional; a click is a deliberate request. */
    ;(window as any).__scrollChatToBottom = (opts?: { onlyIfPinned?: boolean }) => {
      const el = host()
      if (!el) return
      if (opts?.onlyIfPinned && !stickRef.current) return
      el.scrollTop = el.scrollHeight
      stickRef.current = true
      chatAtBottom.value = true
      prevTopRef.current = el.scrollTop
      const id = tabRef.current
      if (id) rememberScroll(id, { scrollTop: el.scrollTop, atBottom: true })
    }
    return () => {
      h.removeEventListener('scroll', onScroll)
      h.removeEventListener('wheel', onWheel)
      h.removeEventListener('keydown', onKey)
      h.removeEventListener('pointerdown', onPointerDown)
      h.removeEventListener('touchmove', onTouchMove)
      doc?.removeEventListener('pointerup', onPointerUp)
      doc?.removeEventListener('pointercancel', onPointerUp)
      mo?.disconnect()
    }
  }, [currentTabId, hasEntries])

  // Mirror the active tab onto the ref each render.
  useEffect(() => { tabRef.current = activeTabId.value ?? null })

  function scrollToBottom(): void {
    const el = host()
    if (!el) return
    el.scrollTop = el.scrollHeight
    stickRef.current = true
    chatAtBottom.value = true
  }

  return { containerRef, scrollToBottom }
}
