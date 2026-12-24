// A chat at its end follows what is written there. A row the reader opens there
// is read from its first line: following its end would take the row, and the
// button that closes it, off the screen.

/** Drawing thousands of lines takes this long at most. */
const DRAWN_MS = 1000

export function watchOpenedRow(host: HTMLElement) {
  let opened: { head: Element; at: number } | null = null
  const onClick = (event: Event): void => {
    const head = (event.target as Element | null)?.closest?.('summary, [aria-expanded]')
    opened = head ? { head, at: performance.now() } : null
  }
  // On the way down: the row's own button stops the event.
  host.addEventListener('click', onClick, true)
  return {
    /** Going to the end of the chat would hide the first line of the row just opened. */
    leavesView(): boolean {
      if (opened && performance.now() - opened.at > DRAWN_MS) opened = null
      if (!opened) return false
      const way = host.scrollHeight - host.scrollTop - host.clientHeight
      return way > opened.head.getBoundingClientRect().top - host.getBoundingClientRect().top
    },
    detach(): void { host.removeEventListener('click', onClick, true) },
  }
}
