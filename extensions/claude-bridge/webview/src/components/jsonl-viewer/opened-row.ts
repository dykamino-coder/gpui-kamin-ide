// A chat at its end follows what is written there. A row the reader opens there
// is read from its first line: following its end would take the row, and the
// button that closes it, off the screen.

const isOpen = (head: Element): boolean => head.matches('summary')
  ? !!(head.parentElement as HTMLDetailsElement | null)?.open
  : head.getAttribute('aria-expanded') === 'true'

export function watchOpenedRow(host: HTMLElement) {
  /** Clicked to be opened. A long row takes a slow machine a while to draw. */
  let opening: Element | null = null
  const onClick = (event: Event): void => {
    const head = (event.target as Element | null)?.closest?.('summary, [aria-expanded]')
    opening = head && !isOpen(head) ? head : null
  }
  // On the way down: the row's own button stops the event.
  host.addEventListener('click', onClick, true)
  return {
    /** Going to the end of the chat would hide the first line of the row just
     *  opened. Asked when the chat has grown; decided once per opened row. */
    leavesView(): boolean {
      if (!opening || !isOpen(opening)) return false
      const top = opening.getBoundingClientRect().top - host.getBoundingClientRect().top
      opening = null
      return host.scrollHeight - host.scrollTop - host.clientHeight > top
    },
    detach(): void { host.removeEventListener('click', onClick, true) },
  }
}
