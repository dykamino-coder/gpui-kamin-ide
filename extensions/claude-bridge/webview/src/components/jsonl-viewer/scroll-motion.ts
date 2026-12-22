// Follows the end of the chat. A short step (a new line, a new row) is eased
// over a few frames; anything longer than the panel lands at once, since the
// rows between are not all mounted. Each frame covers a share of what is left
// to the end as it is then, so steady growth never holds the motion back.
/** The time in which about two thirds of the distance is covered. */
const EASE_MS = 45
type ScrollHost = { scrollTop: number; readonly scrollHeight: number; readonly clientHeight: number }

export interface ScrollMotion {
  /** Go to the end; `immediate` skips the easing. */
  follow(el: ScrollHost, immediate?: boolean): void
  /** Stop where the view is (the reader took over, another chat opened). */
  cancel(): void
  readonly moving: boolean
}

const wantsStillness = (): boolean =>
  typeof window.matchMedia !== 'function' || window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** `landed` hears every position the motion wrote, as the browser took it. */
export function createScrollMotion(landed: (top: number) => void): ScrollMotion {
  let frame: number | undefined
  function cancel(): void {
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = undefined
  }
  function step(el: ScrollHost, elapsed: number): boolean {
    const end = Math.max(0, el.scrollHeight - el.clientHeight)
    const left = end - el.scrollTop
    const ease = elapsed < Infinity && left >= 1 && left <= el.clientHeight
    el.scrollTop = ease ? el.scrollTop + Math.max(1, left * (1 - Math.exp(-elapsed / EASE_MS))) : end
    landed(el.scrollTop)
    return ease
  }
  function follow(el: ScrollHost, immediate = false): void {
    if (frame !== undefined && !immediate) return
    cancel()
    const left = el.scrollHeight - el.clientHeight - el.scrollTop
    if (immediate || left < 1 || left > el.clientHeight || wantsStillness()) { step(el, Infinity); return }
    let last = performance.now()
    const tick = (now: number): void => {
      const elapsed = Math.min(50, Math.max(1, now - last))
      last = now
      frame = step(el, elapsed) ? requestAnimationFrame(tick) : undefined
    }
    frame = requestAnimationFrame(tick)
  }
  return { follow, cancel, get moving() { return frame !== undefined } }
}
