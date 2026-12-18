// Один контроллер восстанавливает позицию, держит низ и сохраняет якорь истории.
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks'
import { chatAtBottom } from '../../signals/ui'
import { rememberScroll, tabScrollMemory } from '../../signals/scroll-memory'
import { captureAnchor, restoreAnchor, type ScrollAnchor } from './scroll-anchor'
import { rowKey } from './scroll-anchor'
import { createScrollMotion } from './scroll-motion'

const AT_BOTTOM_PX = 80
const USER_INTENT_MS = 600
const UP_KEYS = new Set(['ArrowUp', 'PageUp', 'Home'])
export const NEAR_TOP_PX = 400

export interface ScrollPinHandle {
  containerRef: { current: HTMLDivElement | null }
  scrollToBottom: () => void
}

export function useChatScrollPin(
  currentTabId: string | undefined,
  entries: ReadonlyArray<unknown>,
  onNearTop?: () => void,
  viewKey = '',
): ScrollPinHandle {
  const onNearTopRef = useRef(onNearTop)
  onNearTopRef.current = onNearTop
  const containerRef = useRef<HTMLDivElement | null>(null)
  const stickRef = useRef(true)
  const restoringRef = useRef(false)
  const prevTopRef = useRef(0)
  const motionRef = useRef<ReturnType<typeof createScrollMotion> | null>(null)
  if (!motionRef.current) motionRef.current = createScrollMotion(top => { prevTopRef.current = top })
  const motion = motionRef.current
  const pendingSnapRef = useRef(false)
  const animateRef = useRef(false)
  const anchorRef = useRef<ScrollAnchor | null>(null)
  const tabRef = useRef<string | null>(currentTabId ?? null)
  tabRef.current = currentTabId ?? null

  function host(): HTMLElement | null {
    const c = containerRef.current
    return c ? (c.closest('.chat-panel') as HTMLElement | null) ?? c : null
  }
  function distance(el: HTMLElement): number {
    return el.scrollHeight - el.scrollTop - el.clientHeight
  }
  function capture(el: HTMLElement): ScrollAnchor | null {
    const rows = containerRef.current
    return rows && typeof el.getBoundingClientRect === 'function' ? captureAnchor(el, rows) : null
  }
  function settle(animate = false): void {
    const el = host(), rows = containerRef.current
    if (!el) return
    if (stickRef.current) motion.follow(el, !animate)
    else { motion.cancel(); if (anchorRef.current && rows) restoreAnchor(el, rows, anchorRef.current) }
    prevTopRef.current = el.scrollTop
  }
  // Позднее измерение content-visibility тоже проходит через тот же якорь.
  function requestSnap(): void {
    if (pendingSnapRef.current) return
    pendingSnapRef.current = true
    const tab = tabRef.current
    requestAnimationFrame(() => {
      pendingSnapRef.current = false
      if (tab !== tabRef.current) return
      settle(animateRef.current)
      requestAnimationFrame(() => { if (tab === tabRef.current) settle(animateRef.current) })
    })
  }

  const hasEntries = entries.length > 0
  useLayoutEffect(() => {
    if (!currentTabId) return
    motion.cancel()
    animateRef.current = false
    const saved = tabScrollMemory.get(currentTabId)
    if (saved && !saved.atBottom && !hasEntries) {
      stickRef.current = false
      restoringRef.current = true
      return
    }
    const el = host(), rows = containerRef.current
    if (!el) return
    let cancelled = false
    restoringRef.current = true
    anchorRef.current = saved?.anchor ?? null
    if (saved && !saved.atBottom) {
      if (!(saved.anchor && rows && restoreAnchor(el, rows, saved.anchor))) {
        el.scrollTop = Math.max(0, Math.min(saved.scrollTop, el.scrollHeight - el.clientHeight))
      }
    } else el.scrollTop = el.scrollHeight
    stickRef.current = distance(el) < AT_BOTTOM_PX
    chatAtBottom.value = stickRef.current
    prevTopRef.current = el.scrollTop
    anchorRef.current = stickRef.current ? null : capture(el)
    requestAnimationFrame(() => {
      if (!cancelled) { settle(); restoringRef.current = false }
    })
    return () => { cancelled = true }
  }, [currentTabId, hasEntries])

  const viewRef = useRef({ tab: currentTabId, key: viewKey })
  useLayoutEffect(() => {
    const prev = viewRef.current
    viewRef.current = { tab: currentTabId, key: viewKey }
    if (prev.tab !== currentTabId || prev.key === viewKey) return
    stickRef.current = true
    chatAtBottom.value = true
    anchorRef.current = null
    animateRef.current = false
    settle()
  }, [currentTabId, viewKey])

  const edges = useRef({ first: '', last: '', entry: undefined as unknown })
  // Подкачка сверху восстанавливает якорь до paint; рост снизу плавно ведёт к низу.
  useLayoutEffect(() => {
    const first = rowKey(entries[0] ?? {}) ?? '', last = rowKey(entries.at(-1) ?? {}) ?? ''
    const prepend = edges.current.last === last && edges.current.first !== first
    if (prepend) animateRef.current = false
    else if (edges.current.entry && edges.current.entry !== entries.at(-1)) animateRef.current = !restoringRef.current
    edges.current = { first, last, entry: entries.at(-1) }
    settle(animateRef.current)
  })

  useEffect(() => {
    const h = host()
    if (!h) return
    const oldOverflowAnchor = h.style?.overflowAnchor
    if (h.style) h.style.overflowAnchor = 'none'
    let upIntentAt = -Infinity
    let dragging = false
    const intendsUp = () => dragging || performance.now() - upIntentAt < USER_INTENT_MS
    const markUp = () => { upIntentAt = performance.now(); motion.cancel() }
    function onWheel(e: WheelEvent): void { if (e.deltaY < 0) markUp() }
    function onKey(e: KeyboardEvent): void { if (UP_KEYS.has(e.key) || (e.key === ' ' && e.shiftKey)) markUp() }
    function onPointerDown(e: PointerEvent): void { if (e.target === h) dragging = true }
    function onPointerUp(): void { dragging = false }
    function onTouchMove(): void { markUp() }
    function onScroll(): void {
      const top = h!.scrollTop
      const movedUp = top < prevTopRef.current - 1
      const movedDown = top > prevTopRef.current + 1
      const atBottom = distance(h!) < AT_BOTTOM_PX
      if (movedUp && (intendsUp() || (!atBottom && !pendingSnapRef.current))) stickRef.current = false
      else if (atBottom && (stickRef.current || movedDown || distance(h!) <= 1)) stickRef.current = true
      chatAtBottom.value = stickRef.current
      prevTopRef.current = top
      if (restoringRef.current) return
      // Сначала сохраняем нижнюю видимую строку, затем просим более ранние.
      anchorRef.current = stickRef.current ? null : capture(h!)
      const id = tabRef.current
      if (id) rememberScroll(id, { scrollTop: top, atBottom: stickRef.current, anchor: anchorRef.current })
      if (movedUp && top < NEAR_TOP_PX) onNearTopRef.current?.()
    }
    h.addEventListener('scroll', onScroll, { passive: true })
    h.addEventListener('wheel', onWheel, { passive: true })
    h.addEventListener('keydown', onKey)
    h.addEventListener('pointerdown', onPointerDown)
    h.addEventListener('touchmove', onTouchMove, { passive: true })
    const doc = h.ownerDocument as Document | undefined
    doc?.addEventListener('pointerup', onPointerUp)
    doc?.addEventListener('pointercancel', onPointerUp)
    const follow = () => { if (!restoringRef.current) requestSnap() }
    const target = containerRef.current
    const mo = typeof MutationObserver !== 'undefined' ? new MutationObserver(follow) : null
    if (target) mo?.observe(target, { childList: true, subtree: true, characterData: true })
    // Размеры раскрытых content-visibility блоков известны до paint в RO.
    const resize = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => {
      if (!restoringRef.current) { if (animateRef.current) requestSnap(); else settle() }
    }) : null
    resize?.observe(h)
    if (target) resize?.observe(target)
    const jumpToEnd = (opts?: { onlyIfPinned?: boolean }) => {
      if (opts?.onlyIfPinned && !stickRef.current) return
      stickRef.current = true
      chatAtBottom.value = true
      anchorRef.current = null
      settle(!opts?.onlyIfPinned)
      const id = tabRef.current
      if (id) rememberScroll(id, { scrollTop: h.scrollTop, atBottom: true })
    }
    const page = window as Window & { __scrollChatToBottom?: typeof jumpToEnd }
    page.__scrollChatToBottom = jumpToEnd
    return () => {
      if (page.__scrollChatToBottom === jumpToEnd) delete page.__scrollChatToBottom
      if (h.style) h.style.overflowAnchor = oldOverflowAnchor ?? ''
      h.removeEventListener('scroll', onScroll)
      h.removeEventListener('wheel', onWheel)
      h.removeEventListener('keydown', onKey)
      h.removeEventListener('pointerdown', onPointerDown)
      h.removeEventListener('touchmove', onTouchMove)
      doc?.removeEventListener('pointerup', onPointerUp)
      doc?.removeEventListener('pointercancel', onPointerUp)
      mo?.disconnect()
      resize?.disconnect()
      motion.cancel()
    }
  }, [currentTabId, hasEntries])

  function scrollToBottom(): void {
    stickRef.current = true
    chatAtBottom.value = true
    anchorRef.current = null
    settle(true)
  }
  return { containerRef, scrollToBottom }
}
