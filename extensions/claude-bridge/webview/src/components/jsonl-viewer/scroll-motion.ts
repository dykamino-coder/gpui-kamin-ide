// Единственный RAF: новый низ продолжает движение от текущего scrollTop.
const DURATION_MS = 180
type ScrollHost = { scrollTop: number; scrollHeight: number; clientHeight: number }

export function createScrollMotion(onWrite: (top: number) => void) {
  let frame: number | null = null
  let target = 0, from = 0, started = 0
  function cancel(): void {
    if (frame !== null) cancelAnimationFrame(frame)
    frame = null
  }
  function write(el: ScrollHost, top: number): void {
    el.scrollTop = top
    onWrite(el.scrollTop)
  }
  function follow(el: ScrollHost, immediate: boolean): void {
    const next = Math.max(0, el.scrollHeight - el.clientHeight)
    const reduced = typeof window.matchMedia !== 'function' || window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (immediate || reduced || next < el.scrollTop) { cancel(); write(el, next); return }
    if (frame !== null && target === next) return
    cancel()
    if (Math.abs(next - el.scrollTop) < 0.5) { write(el, next); return }
    target = next; from = el.scrollTop; started = performance.now()
    const tick = (now: number) => {
      frame = null
      const latest = Math.max(0, el.scrollHeight - el.clientHeight)
      if (latest !== target) { follow(el, false); return }
      const progress = Math.min(1, Math.max(0, (now - started) / DURATION_MS))
      write(el, from + (target - from) * (1 - (1 - progress) ** 3))
      if (progress < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
  }
  return { follow, cancel }
}
