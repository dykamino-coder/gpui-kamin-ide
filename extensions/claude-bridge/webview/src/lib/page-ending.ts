// The listeners a window has for `pagehide` run in the order they were added,
// capture or not, and closing the connection is one of them. This one is added
// first: the modules that close the connection import this module.
const last = new Set<() => void>()
if (typeof window !== 'undefined') window.addEventListener('pagehide', () => { for (const tell of [...last]) tell() })

/** `tell` runs as the page ends, or goes to the back/forward cache, while the host can still be told. */
export function onPageEnding(tell: () => void): () => void {
  last.add(tell)
  return () => { last.delete(tell) }
}