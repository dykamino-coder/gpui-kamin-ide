// Rows are added above the reader only while the chat stands still. Chromium
// runs a wheel step as an animation; rows added above in the middle of it make
// the browser move the text back in that frame and drop the rest of the step.

/** No scroll event for this long means that the wheel step is over. */
const REST_MS = 120

const movedAt = new WeakMap<HTMLElement, number>()

/** The scroll surface moved just now. */
export function markScroll(host: HTMLElement): void {
  movedAt.set(host, performance.now())
}

/** The reader is about to run out of rows, so the new ones cannot wait. */
function urgent(host: HTMLElement): boolean {
  return host.scrollTop <= host.clientHeight / 2
}

/** Run `insert` once the chat around `inside` stands still, or at once when the
 *  reader is near the first drawn row. Returns the way to give it up. */
export function insertAtRest(inside: HTMLElement | null, insert: () => void): () => void {
  const host = inside?.closest<HTMLElement>('.chat-panel') ?? inside
  let timer: number | undefined
  const stop = (): void => {
    window.clearTimeout(timer)
    host?.removeEventListener('scroll', check)
  }
  function check(): void {
    window.clearTimeout(timer)
    const left = host ? (movedAt.get(host) ?? -Infinity) + REST_MS - performance.now() : 0
    if (!host || left <= 0 || urgent(host)) {
      stop()
      insert()
    } else timer = window.setTimeout(check, left)
  }
  host?.addEventListener('scroll', check, { passive: true })
  check()
  return stop
}
