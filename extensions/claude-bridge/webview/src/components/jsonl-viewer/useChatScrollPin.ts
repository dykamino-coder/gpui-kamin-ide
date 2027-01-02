// Restore each tab's reading position and derive the bottom pin from the
// actual landing. Follow new rows, streaming text and changes in viewport
// height only while pinned. Scrolling up releases the pin.

import { useEffect, useLayoutEffect, useRef } from 'preact/hooks'
import { listenForScrollInput } from './scroll-input'
import { watchOpenedRow } from './opened-row'
import { createScrollMotion, ownScroll, scrollCounters } from './scroll-motion'
import { activeTabId } from '../../signals/tabs'
import { chatAtBottom } from '../../signals/ui'
import { shortAbove, viewportUnfilled } from './fill-viewport'
import { rememberScroll } from '../../signals/scroll-memory'
import { AT_BOTTOM_PX, useRestoredPlace } from './restored-place'
import { captureAnchor, type ScrollReader } from './scroll-anchor'
import { createFeedRest } from './feed-rest'
import { createOldRowsHold } from './old-rows-hold'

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
  drag?: (active: boolean) => void,
): ScrollPinHandle {
  const reader = useRef<ScrollReader | null>(null)
  const onNearTopRef = useRef(onNearTop)
  onNearTopRef.current = onNearTop
  const entriesLength = entries.length
  const containerRef = useRef<HTMLDivElement | null>(null)
  // Whether the view should follow the bottom as content grows.
  const stickRef = useRef<boolean>(true)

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

  const restRef = useRef<ReturnType<typeof createFeedRest> | null>(null)
  const landed = (top: number): void => { prevTopRef.current = top }
  const holdRef = useRef<ReturnType<typeof createOldRowsHold> | null>(null)
  const motion = motionRef.current ??= createScrollMotion(() => stickRef.current && !containerRef.current?.inert ? host() : null, landed, () => restRef.current?.settle(true))
  useLayoutEffect(() => motion.cancel, [currentTabId, viewKey])

  const hasEntries = entriesLength > 0
  const restoringRef = useRestoredPlace(currentTabId, hasEntries, {
    host, container: containerRef, pin, pinned: () => stickRef.current,
    toEnd: () => motion.land(true),
    placed: landed,
    settled: () => motion.follow(true),
  })

  // A new segment of the same tab starts pinned. Tab changes use the saved position above.
  const viewRef = useRef({ tab: currentTabId, key: viewKey })
  useLayoutEffect(() => {
    const prev = viewRef.current
    viewRef.current = { tab: currentTabId, key: viewKey }
    if (prev.tab !== currentTabId || prev.key === viewKey) return
    pin(true)
    motion.land(true)
    motion.follow(true)
  }, [currentTabId, viewKey])

  // Replacing a streaming entry changes the array reference but can preserve its length.
  useEffect(() => {
    if (stickRef.current) motion.follow(restoringRef.current !== null)
  }, [entries])

  // Scroll handling + growth observation, wired to the stable scroll host.
  useEffect(() => {
    const h = host()
    if (!h) return
    const target = containerRef.current
    const rest = restRef.current ??= target && createFeedRest(h, target, landed)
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
    // While a chat opens at its end, rows added above it do not move it.
    const fillIfShort = () => {
      if ((!restoringRef.current || (hasEntries && stickRef.current)) && viewportUnfilled(h.scrollHeight, h.clientHeight, NEAR_TOP_PX))
        onNearTopRef.current?.(true)
    }
    const recordPosition = (top: number, following = false) => {
      const id = tabRef.current
      lastGap = distFromBottom(h)
      if (id) {
        const rows = containerRef.current
        const sample = !stickRef.current && rows ? captureAnchor(h, rows) : null
        // Following a growing tail isn't a reading choice. Only the transition
        // back to the bottom can supersede a place still arriving from the host.
        const anchor = reader.current?.(sample, stickRef.current) ?? sample?.anchor ?? null
        if (!following) rememberScroll(id, { scrollTop: top, atBottom: stickRef.current, anchor })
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
    const onScroll = (): void => {
      if (!restoringRef.current) rest?.settle(stickRef.current, !stickRef.current || intendsUp() || rest.sameChat())
      const wasPinned = stickRef.current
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
        // On a busy page a chat opens for longer than a reader waits. His place was
        // not remembered then, and he came back to the end.
        restoringRef.current?.end()
        // A chat that waits for the part its reader was in stands at its end meanwhile:
        // taken for his return there, it let that part go again.
      } else if (atBottom && (stickRef.current || (!restoringRef.current && (movedDown || gap <= 1)))) {
        stickRef.current = true
        // Returning to the end consumes the prior upward gesture. Trimming
        // offscreen rows can immediately clamp scrollTop in the same gesture.
        if (movedDown && gap <= 1) upIntentAt = -Infinity
      }
      pin(stickRef.current, h)
      if (movedUp && stickRef.current && !restoringRef.current) scrollCounters.upJumps++
      landed(top)
      lastGap = gap
      rest?.mark()
      if (restoringRef.current) return
      // Scrolled near the top → auto-load the next chunk of older messages
      // (replaces the "show earlier" button — plain scrolling is enough).
      if (movedUp && (top < NEAR_TOP_PX || shortAbove(top, h.clientHeight))) {
        onNearTopRef.current?.()
      }
      recordPosition(top, wasPinned && stickRef.current)
    }
    h.addEventListener('scroll', onScroll, { passive: true })
    const detachInput = listenForScrollInput(h, askOlder, active => {
      dragging = active
      drag?.(active)
      if (active) motion.cancel()
    })

    const row = watchOpenedRow(h)
    const follow = (go: (jump: boolean) => void) => {
      if (!stickRef.current || restoringRef.current || target?.inert) return
      if (!row.leavesView()) return go(false)
      motion.cancel()
      pin(false, h)
      recordPosition(h.scrollTop)
    }
    // Inner content can grow without resizing its flex box. The outer scroll
    // host shrinks when the composer gains attachments without changing rows.
    const mo = typeof MutationObserver !== 'undefined' ? new MutationObserver(() => follow(motion.follow)) : null
    if (target) mo?.observe(target, { childList: true, subtree: true, characterData: true })
    const resize = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => {
      // The layout of this frame is done and nothing of it is painted yet.
      if ((holdRef.current ??= createOldRowsHold())(h, !!target?.inert)) return landed(h.scrollTop)
      if (restoringRef.current) rest?.open()
      else rest?.settle(stickRef.current)
      restoringRef.current?.place()
      follow(motion.land)
      rest?.mark()
      fillIfShort()
    }) : null
    resize?.observe(h)
    if (target && target !== h) resize?.observe(target)

    // Replay completion respects a reader who scrolled up; a click always jumps.
    const jumpToEnd = (opts?: { onlyIfPinned?: boolean }) => {
      const el = host()
      if (!el) return
      // A replay may finish before either the layout or the first rows.
      // Follow if pinned, leaving the saved place for useRestoredPlace.
      if (opts?.onlyIfPinned) return motion.land(true)
      upIntentAt = -Infinity // the click came after the wheel
      // The place a chat opens at is given up: held on, it took the view back.
      restoringRef.current?.end()
      motion.cancel()
      el.scrollTop = el.scrollHeight
      pin(true, el)
      landed(el.scrollTop)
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
  }, [currentTabId, hasEntries, viewKey, drag])

  // Mirror the active tab onto the ref each render.
  useEffect(() => { tabRef.current = activeTabId.value ?? null })

  return { containerRef, reader }
}
