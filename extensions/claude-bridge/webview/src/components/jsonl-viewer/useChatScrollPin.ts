// Restore each tab's reading position and derive the bottom pin from the
// actual landing. Follow new rows, streaming text and changes in viewport
// height only while pinned. Scrolling up releases the pin.

import { useEffect, useRef } from 'preact/hooks'
import { listenForScrollInput } from './scroll-input'
import { watchOpenedRow } from './opened-row'
import { createScrollMotion, ownScroll, scrollCounters } from './scroll-motion'
import { activeTabId } from '../../signals/tabs'
import { chatAtBottom } from '../../signals/ui'
import { shortAbove, viewportUnfilled } from './fill-viewport'
import { rememberScroll, tabScrollMemory } from '../../signals/scroll-memory'
import { captureAnchor, restoreAnchor, type ScrollReader } from './scroll-anchor'

// Distance (px) from the bottom still counted as "at bottom".
const AT_BOTTOM_PX = 80
// How long after a wheel/key/touch input a scroll-up counts as the reader's.
const USER_INTENT_MS = 600
// Fetch earlier messages as the viewport approaches the start.
export const NEAR_TOP_PX = 400

export interface ScrollPinHandle {
  reader: { current: ScrollReader | null }
  containerRef: { current: HTMLDivElement | null }
}

export function useChatScrollPin(
  currentTabId: string | undefined,
  entries: ReadonlyArray<unknown>,
  onNearTop?: (fill?: boolean) => void,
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
  const motionRef = useRef<ReturnType<typeof createScrollMotion> | null>(null)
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

  /** Pinned: the motion keeps the view at the end. Not pinned: the browser keeps the reader's place. */
  function pin(on: boolean, el = host()): void {
    stickRef.current = chatAtBottom.value = on
    if (el) ownScroll(el, on)
  }

  const motion = motionRef.current ??= createScrollMotion(
    () => stickRef.current ? host() : null,
    top => { prevTopRef.current = top },
  )
  useEffect(() => motion.cancel, [currentTabId, viewKey])

  // Restore after replay. An empty viewport would incorrectly pin a tab previously left above the end.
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
        pin(atBottom, el)
        prevTopRef.current = el.scrollTop
        // What the rows grew by until now was not followed.
        requestAnimationFrame(() => { if (!cancelled) { restoringRef.current = false; motion.follow(true) } })
      })
    })
    return () => { cancelled = true }
  }, [currentTabId, hasEntries])

  // A new segment of the same tab starts pinned. Tab changes use the saved position above.
  const viewRef = useRef({ tab: currentTabId, key: viewKey })
  useEffect(() => {
    const prev = viewRef.current
    viewRef.current = { tab: currentTabId, key: viewKey }
    if (prev.tab !== currentTabId || prev.key === viewKey) return
    pin(true)
    motion.follow(true)
  }, [currentTabId, viewKey])

  // Replacing a streaming entry changes the array reference but can preserve its length.
  useEffect(() => {
    if (stickRef.current) motion.follow(restoringRef.current)
  }, [entries])

  // Scroll handling + growth observation, wired to the stable scroll host.
  useEffect(() => {
    const h = host()
    if (!h) return
    // Input is scoped to the shown segment. A recent wheel in a tall
    // archive must not unpin the next page when its layout shrinks.
    let upIntentAt = -Infinity
    let dragging = false
    // How far the end was at the last look. An older page raises scrollTop and
    // leaves this alone: only the reader's own way down brings the end closer.
    let lastGap = 0
    const intendsUp = (): boolean => dragging || performance.now() - upIntentAt < USER_INTENT_MS
    const markUp = (): void => {
      upIntentAt = performance.now()
      motion.yieldToReader()
    }
    // A fold can remove overflow, leaving no scroll event to trigger the next page.
    const fillIfShort = () => {
      if (!restoringRef.current && viewportUnfilled(h.scrollHeight, h.clientHeight, NEAR_TOP_PX))
        onNearTopRef.current?.(true)
    }
    const recordPosition = (top: number) => {
      const id = tabRef.current
      lastGap = distFromBottom(h)
      if (id) {
        const rows = containerRef.current
        const sample = !stickRef.current && rows ? captureAnchor(h, rows) : null
        rememberScroll(id, { scrollTop: top, atBottom: stickRef.current, anchor: sample?.anchor ?? null })
        reader.current?.(sample, stickRef.current)
      }
    }
    // At zero, the browser cannot scroll further. Re-sample after a prepend:
    // the top can now be a virtual spacer and the old cursor can be far below.
    const askOlder = () => {
      markUp()
      if (restoringRef.current || h.scrollTop > 1 || h.clientHeight <= 0) return
      const fill = viewportUnfilled(h.scrollHeight, h.clientHeight, NEAR_TOP_PX)
      if (!fill) {
        pin(false, h)
        recordPosition(h.scrollTop)
      }
      onNearTopRef.current?.(fill)
    }
    function onScroll(): void {
      if (!h) return
      const top = h.scrollTop
      const movedUp = top < prevTopRef.current - 1
      const gap = distFromBottom(h)
      const movedDown = top > prevTopRef.current + 1 && gap < lastGap - 1
      const atBottom = gap < AT_BOTTOM_PX
      // Chromium can shift the anchor by a whole row when a streaming turn
      // replaces an offscreen row. Let the pending snap settle that layout.
      // So can the first rows of an opened chat, as they get their real heights.
      // Reader input always wins, even inside the band or during a snap.
      if (movedUp && (intendsUp() || (!atBottom && !motion.pending && !restoringRef.current))) {
        motion.cancel()
        stickRef.current = false
      } else if (atBottom && (stickRef.current || movedDown || gap <= 1)) {
        stickRef.current = true
        // Returning to the end consumes the prior upward gesture. Trimming
        // offscreen rows can immediately clamp scrollTop in the same gesture.
        if (movedDown && gap <= 1) upIntentAt = -Infinity
      }
      pin(stickRef.current, h)
      if (movedUp && stickRef.current && !restoringRef.current) scrollCounters.upJumps++
      prevTopRef.current = top
      lastGap = gap
      if (restoringRef.current) return
      // Scrolled near the top → auto-load the next chunk of older messages
      // (replaces the "show earlier" button — plain scrolling is enough).
      if (movedUp && (top < NEAR_TOP_PX || shortAbove(top, h.clientHeight))) {
        onNearTopRef.current?.()
      }
      recordPosition(top)
    }
    h.addEventListener('scroll', onScroll, { passive: true })
    const detachInput = listenForScrollInput(h, askOlder, active => {
      dragging = active
      if (active) motion.cancel()
    })

    const row = watchOpenedRow(h)
    const follow = () => {
      if (!stickRef.current || restoringRef.current) return
      if (row.leavesView()) {
        motion.cancel()
        pin(false, h)
        recordPosition(h.scrollTop)
      } else motion.follow(false)
    }
    // Inner content can grow without resizing its flex box. The outer scroll
    // host shrinks when the composer gains attachments without changing rows.
    const target = containerRef.current
    const mo = typeof MutationObserver !== 'undefined' ? new MutationObserver(follow) : null
    if (target) mo?.observe(target, { childList: true, subtree: true, characterData: true })
    const resize = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => {
      follow()
      fillIfShort()
    }) : null
    resize?.observe(h)
    if (target && target !== h) resize?.observe(target)

    // Replay completion respects a reader who scrolled up; a click always jumps.
    const jumpToEnd = (opts?: { onlyIfPinned?: boolean }) => {
      const el = host()
      if (!el) return
      if (!opts?.onlyIfPinned) upIntentAt = -Infinity // the click came after the wheel
      else if (!stickRef.current) return
      motion.cancel()
      el.scrollTop = el.scrollHeight
      pin(true, el)
      prevTopRef.current = el.scrollTop
      if (tabRef.current) rememberScroll(tabRef.current, { scrollTop: el.scrollTop, atBottom: true })
    }
    window.__scrollChatToBottom = jumpToEnd
    return () => {
      if (window.__scrollChatToBottom === jumpToEnd) delete window.__scrollChatToBottom
      h.removeEventListener('scroll', onScroll)
      detachInput()
      row.detach()
      mo?.disconnect()
      resize?.disconnect()
    }
  }, [currentTabId, hasEntries, viewKey])

  // Mirror the active tab onto the ref each render.
  useEffect(() => { tabRef.current = activeTabId.value ?? null })

  return { containerRef, reader }
}
