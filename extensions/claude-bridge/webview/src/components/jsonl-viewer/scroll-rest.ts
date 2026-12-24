// Rows are added above the reader only while the chat stands still. Chromium
// runs a wheel step as an animation; rows added above in the middle of it make
// the browser move the text back in that frame and drop the rest of the step.

/** No scroll event for this long means that the wheel step is over. */
const REST_MS = 120
/** One wheel step takes up to 300 ms in the client. A longer movement is a run of them. */
const STEP_MS = 450

type Motion = { from: number; last: number }
const motions = new WeakMap<HTMLElement, Motion>()

/** The scroll surface moved just now. */
export function markScroll(host: HTMLElement): void {
  const last = performance.now()
  const motion = motions.get(host)
  if (motion && last - motion.last < REST_MS) motion.last = last
  else motions.set(host, { from: last, last })
}

/** So close to the first drawn row the new ones cannot wait: a wheel step ends
 *  there, and at zero the browser no longer holds the place. */
const EDGE_PX = 100

/** A reader who keeps turning the wheel must not run into the edge. In a run of
 *  steps a lost part of one is not seen, so the rows come a screen ahead. */
function mustInsert(host: HTMLElement, motion: Motion): boolean {
  return host.scrollTop <= (motion.last - motion.from > STEP_MS ? host.clientHeight : EDGE_PX)
}

/** Fewer than two screens are drawn above the reader. A page of history can fold
 *  into a few lines, so the next one is asked for until this much is there. */
export function shortAbove(inside: HTMLElement | null): boolean {
  const host = inside?.closest<HTMLElement>('.chat-panel')
  return !!host?.clientHeight && host.scrollTop < 2 * host.clientHeight
}

/** Run `insert` once the chat around `inside` stands still, or at once when the
 *  rows are needed now. Returns the way to give it up. */
export function insertAtRest(inside: HTMLElement | null, insert: () => void): () => void {
  const host = inside?.closest<HTMLElement>('.chat-panel') ?? inside
  let timer: number | undefined
  const stop = (): void => {
    window.clearTimeout(timer)
    host?.removeEventListener('scroll', check)
  }
  function check(): void {
    window.clearTimeout(timer)
    const motion = host && motions.get(host)
    const left = motion ? motion.last + REST_MS - performance.now() : 0
    if (!motion || left <= 0 || mustInsert(host, motion)) {
      stop()
      insert()
    } else timer = window.setTimeout(check, left)
  }
  host?.addEventListener('scroll', check, { passive: true })
  check()
  return stop
}
