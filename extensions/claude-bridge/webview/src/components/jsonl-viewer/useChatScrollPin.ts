// Restore each tab's reading position and derive the bottom pin from the
// actual landing. Follow new rows, streaming text and changes in viewport
// height only while pinned. Scrolling up releases the pin.

import { useEffect, useRef } from 'preact/hooks'
import { activeTabId } from '../../signals/tabs'
import { chatAtBottom } from '../../signals/ui'
import { rememberScroll, tabScrollMemory } from '../../signals/scroll-memory'
import { captureAnchor, restoreAnchor, type ScrollReader } from './scroll-anchor'
import { createScrollMotion, type ScrollMotion } from './scroll-motion'

// Distance (px) from the bottom still counted as "at bottom".
const AT_BOTTOM_PX = 80
// How long after a wheel/key/touch input a scroll-up counts as the reader's.
const USER_INTENT_MS = 600
const UP_KEYS = new Set(['ArrowUp', 'PageUp', 'Home'])
// Distance (px) from the top that triggers auto-loading older messages — so the
// user just scrolls up instead of clicking a "show earlier" button.
export const NEAR_TOP_PX = 400

export interface ScrollPinHandle {
  reader: { current: ScrollReader | null }
  containerRef: { current: HTMLDivElement | null }
}

export function useChatScrollPin(
  currentTabId: string | undefined,
  entries: ReadonlyArray<unknown>,
  onNearTop?: () => void,
  /** Which conversation segment of the tab is shown; '' when the caller has none. */
  viewKey = '',
): ScrollPinHandle {
  const reader = useRef<ScrollReader | null>(null)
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

  // Records each landed position before the asynchronous scroll event. A
  // boolean "ignore next scroll" guard outlives no-op snaps (no event is
  // emitted), then swallows the reader's first upward scroll instead.
  const motionRef = useRef<ScrollMotion | null>(null)
  const motion = (motionRef.current ??= createScrollMotion(top => { prevTopRef.current = top }))
  // The next snap lands at once: the view changed, not the conversation.
  const jumpRef = useRef<boolean>(false)
  function snap(jump: boolean): void {
    const el = host()
    if (el && stickRef.current) motion.follow(el, jump || restoringRef.current)
  }

  // Two rAFs: the first lands the scroll, the second re-snaps after any late
  // layout (content-visibility entries measure their real height only once
  // near the viewport, so the first snap can stop a few px short).
  function requestSnap(jump = false): void {
    if (jump) jumpRef.current = true
    if (pendingSnapRef.current) return
    pendingSnapRef.current = true
    const tab = tabRef.current
    requestAnimationFrame(() => {
      pendingSnapRef.current = false
      if (tab !== tabRef.current) return
      const jump = jumpRef.current
      jumpRef.current = false
      snap(jump)
      requestAnimationFrame(() => { if (tab === tabRef.current) snap(jump) })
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
    motion.cancel()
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
    requestSnap(true)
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
    const markUp = (): void => { upIntentAt = performance.now(); motion.cancel() }
    function onWheel(e: WheelEvent): void { if (e.deltaY < 0) markUp() }
    function onKey(e: KeyboardEvent): void { if (UP_KEYS.has(e.key) || (e.key === ' ' && e.shiftKey)) markUp() }
    // Only a press on the scroll surface itself (its scrollbar), not on a row.
    function onPointerDown(e: PointerEvent): void { if (e.target === h) { dragging = true; motion.cancel() } }
    function onPointerUp(): void { dragging = false }
    function onTouchMove(): void { markUp() }
    function onScroll(): void {
      if (!h) return
      const top = h.scrollTop
      const movedUp = top < prevTopRef.current - 1
      const movedDown = top > prevTopRef.current + 1
      const atBottom = distFromBottom(h) < AT_BOTTOM_PX
      // Chromium can shift the anchor by a whole row when a streaming turn
      // replaces an offscreen row. Let the pending snap settle that layout.
      // Reader input always wins, even inside the band or during a snap.
      if (movedUp && (intendsUp() || (!atBottom && !pendingSnapRef.current && !motion.moving))) stickRef.current = false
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
        const sample = !stickRef.current && rows ? captureAnchor(h, rows) : null
        rememberScroll(id, { scrollTop: top, atBottom: stickRef.current, anchor: sample?.anchor ?? null })
        reader.current?.(sample, stickRef.current)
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

    const follow = (jump = false) => {
      if (stickRef.current && !restoringRef.current) requestSnap(jump)
    }
    // Inner content can grow without resizing its flex box. The outer scroll
    // host shrinks when the composer gains attachments without changing rows.
    const target = containerRef.current
    const mo = typeof MutationObserver !== 'undefined' ? new MutationObserver(() => follow()) : null
    if (target) mo?.observe(target, { childList: true, subtree: true, characterData: true })
    const resize = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => follow(true)) : null
    resize?.observe(h)

    // Replay completion respects a reader who scrolled up; a click always jumps.
    const jumpToEnd = (opts?: { onlyIfPinned?: boolean }) => {
      const el = host()
      if (!el) return
      if (opts?.onlyIfPinned && !stickRef.current) return
      motion.follow(el, true)
      stickRef.current = true
      chatAtBottom.value = true
      const id = tabRef.current
      if (id) rememberScroll(id, { scrollTop: el.scrollTop, atBottom: true })
    }
    const page = window as Window & { __scrollChatToBottom?: typeof jumpToEnd }
    page.__scrollChatToBottom = jumpToEnd
    return () => {
      motion.cancel()
      if (page.__scrollChatToBottom === jumpToEnd) delete page.__scrollChatToBottom
      h.removeEventListener('scroll', onScroll)
      h.removeEventListener('wheel', onWheel)
      h.removeEventListener('keydown', onKey)
      h.removeEventListener('pointerdown', onPointerDown)
      h.removeEventListener('touchmove', onTouchMove)
      doc?.removeEventListener('pointerup', onPointerUp)
      doc?.removeEventListener('pointercancel', onPointerUp)
      mo?.disconnect()
      resize?.disconnect()
    }
  }, [currentTabId, hasEntries])

  // Mirror the active tab onto the ref each render.
  useEffect(() => { tabRef.current = activeTabId.value ?? null })

  return { containerRef, reader }
}
