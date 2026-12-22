const DURATION_MS = 180

/** Follow live text in one animation frame loop. Read layout only on a frame,
 * even when both observers and the transcript notify us in the same task. */
export function createScrollMotion(host: () => HTMLElement | null, landed: (top: number) => void) {
  let frame: number | null = null
  let immediate = false
  let previous = 0, started = 0, from = 0, target = 0

  function cancel(): void {
    if (frame !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame)
    frame = null
  }

  function tick(now: number): void {
    frame = null
    const el = host()
    if (!el) return
    const height = el.clientHeight
    const end = Math.max(0, el.scrollHeight - height)
    const top = el.scrollTop
    if (end === top) return
    // Jump directly on history loads and layout shrink. Never animate back
    // through the page when a tool folds or a large virtual window changes.
    if (immediate || end <= top + 1 || end - top >= height) {
      el.scrollTop = end
      landed(el.scrollTop)
      return
    }
    if (target !== end || top < from) {
      // Continue from the last painted frame. Restarting at "now" would
      // stall indefinitely when every streamed chunk changes the height.
      started = previous
      from = top
      target = end
    }
    previous = now
    const progress = Math.min(1, Math.max(0, (now - started) / DURATION_MS))
    el.scrollTop = Math.max(top, from + (target - from) * (1 - (1 - progress) ** 3))
    const actual = el.scrollTop
    landed(actual)
    if (progress < 1 && actual < end) frame = requestAnimationFrame(tick)
  }

  function follow(jump: boolean): void {
    if (frame !== null) {
      immediate ||= jump
      return
    }
    immediate = jump || typeof window.matchMedia !== 'function' ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    previous = performance.now()
    target = NaN
    frame = requestAnimationFrame(tick)
  }

  return { follow, cancel, get pending() { return frame !== null } }
}
