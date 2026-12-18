
import { useEffect, useRef } from 'preact/hooks'
import { activeTabId } from '../../signals/tabs'
import { chatAtBottom } from '../../signals/ui'
import { rememberScroll, tabScrollMemory } from '../../signals/scroll-memory'
import { captureAnchor, restoreAnchor } from './scroll-anchor'

const AT_BOTTOM_PX = 80
const USER_INTENT_MS = 600
const UP_KEYS = new Set(['ArrowUp', 'PageUp', 'Home'])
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
  navigation?: { onNearBottom(): void; onJumpEnd(): void; hasNewer(): boolean },
): ScrollPinHandle {
  const navigationRef = useRef(navigation)
  navigationRef.current = navigation
  const onNearTopRef = useRef(onNearTop)
  onNearTopRef.current = onNearTop
  const entriesLength = entries.length
  const containerRef = useRef<HTMLDivElement | null>(null)
  const stickRef = useRef<boolean>(true)
  const restoringRef = useRef<boolean>(false)
  const prevTopRef = useRef<number>(0)
  const pendingSnapRef = useRef<boolean>(false)
  const tabRef = useRef<string | null>(currentTabId ?? null)
  tabRef.current = currentTabId ?? null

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
    if (!el || !stickRef.current || navigationRef.current?.hasNewer()) return
    el.scrollTop = el.scrollHeight
    prevTopRef.current = el.scrollTop
  }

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
          const container = containerRef.current
          if (!(saved.anchor && container && restoreAnchor(el, container, saved.anchor))) {
            el.scrollTop = Math.max(0, Math.min(saved.scrollTop, el.scrollHeight - el.clientHeight))
          }
        } else {
          el.scrollTop = el.scrollHeight
        }
        const atBottom = distFromBottom(el) < AT_BOTTOM_PX && !navigationRef.current?.hasNewer()
        stickRef.current = atBottom
        chatAtBottom.value = atBottom
        prevTopRef.current = el.scrollTop
        requestAnimationFrame(() => { if (!cancelled) restoringRef.current = false })
      })
    })
    return () => { cancelled = true }
  }, [currentTabId, hasEntries])

  const viewRef = useRef({ tab: currentTabId, key: viewKey })
  useEffect(() => {
    const prev = viewRef.current
    viewRef.current = { tab: currentTabId, key: viewKey }
    if (prev.tab !== currentTabId || prev.key === viewKey) return
    stickRef.current = true
    chatAtBottom.value = true
    requestSnap()
  }, [currentTabId, viewKey])

  useEffect(() => {
    if (stickRef.current) requestSnap()
  }, [entries])

  useEffect(() => {
    const h = host()
    if (!h) return
    let upIntentAt = -Infinity
    let directionAt = -Infinity
    let direction = 0
    let dragging = false
    const intendsUp = (): boolean => dragging || performance.now() - upIntentAt < USER_INTENT_MS
    const markUp = (): void => { upIntentAt = performance.now() }
    const markDirection = (value: number): void => { direction = value; directionAt = performance.now() }
    function onWheel(e: WheelEvent): void {
      markDirection(Math.sign(e.deltaY))
      if (e.deltaY < 0) {
        markUp()
        if (h && h.scrollTop < NEAR_TOP_PX) onNearTopRef.current?.()
      } else if (h && distFromBottom(h) < NEAR_TOP_PX) navigationRef.current?.onNearBottom()
    }
    function onKey(e: KeyboardEvent): void {
      const up = UP_KEYS.has(e.key) || (e.key === ' ' && e.shiftKey)
      markDirection(up ? -1 : 0)
      if (up) markUp()
    }
    function onPointerDown(e: PointerEvent): void { if (e.target === h) { dragging = true; markDirection(0) } }
    function onPointerUp(): void { dragging = false }
    function onTouchMove(): void { markDirection(0); markUp() }
    function onScroll(): void {
      if (!h) return
      const top = h.scrollTop
      const movedUp = top < prevTopRef.current - 1
      const movedDown = top > prevTopRef.current + 1
      const atBottom = distFromBottom(h) < AT_BOTTOM_PX && !navigationRef.current?.hasNewer()
      if (movedUp && (intendsUp() || (!atBottom && !pendingSnapRef.current))) stickRef.current = false
      else if (atBottom && (stickRef.current || movedDown || distFromBottom(h) <= 1)) stickRef.current = true
      chatAtBottom.value = stickRef.current
      prevTopRef.current = top
      if (restoringRef.current) return
      // Restoring a page's anchor can move scrollTop against the reader's
      // wheel. That compensation must not request the page just evicted.
      const intent = performance.now() - directionAt < USER_INTENT_MS ? direction : 0
      if (movedUp && intent <= 0 && top < NEAR_TOP_PX) {
        onNearTopRef.current?.()
      }
      if (movedDown && intent >= 0 && distFromBottom(h) < NEAR_TOP_PX) navigationRef.current?.onNearBottom()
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
    const doc = h.ownerDocument as Document | undefined
    doc?.addEventListener('pointerup', onPointerUp)
    doc?.addEventListener('pointercancel', onPointerUp)

    const follow = () => {
      if (stickRef.current && !restoringRef.current) requestSnap()
    }
    const target = containerRef.current
    const mo = typeof MutationObserver !== 'undefined' ? new MutationObserver(follow) : null
    if (target) mo?.observe(target, { childList: true, subtree: true, characterData: true })
    const resize = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(follow) : null
    resize?.observe(h)

    const jumpToEnd = (opts?: { onlyIfPinned?: boolean }) => {
      const el = host()
      if (!el) return
      if (opts?.onlyIfPinned && !stickRef.current) return
      navigationRef.current?.onJumpEnd()
      el.scrollTop = el.scrollHeight
      stickRef.current = true
      requestSnap()
      chatAtBottom.value = true
      prevTopRef.current = el.scrollTop
      const id = tabRef.current
      if (id) rememberScroll(id, { scrollTop: el.scrollTop, atBottom: true })
    }
    const page = window as Window & { __scrollChatToBottom?: typeof jumpToEnd }
    page.__scrollChatToBottom = jumpToEnd
    return () => {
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

  useEffect(() => { tabRef.current = activeTabId.value ?? null })

  function scrollToBottom(): void {
    const el = host()
    if (!el) return
    navigationRef.current?.onJumpEnd()
    el.scrollTop = el.scrollHeight
    stickRef.current = true
    requestSnap()
    chatAtBottom.value = true
  }

  return { containerRef, scrollToBottom }
}
