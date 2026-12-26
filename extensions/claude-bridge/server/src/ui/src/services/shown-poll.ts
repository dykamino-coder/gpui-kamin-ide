type Page = Pick<Document, 'hidden' | 'addEventListener' | 'removeEventListener'>

/** Repeats `read` while somebody can see the page: nothing is asked for a hidden
 *  one, and a page shown again after a longer break asks at once. */
export function pollWhileShown(read: () => unknown, everyMs: number, page: Page = document): () => void {
  let last = Date.now()
  const run = () => {
    if (page.hidden) return
    last = Date.now()
    read()
  }
  const shown = () => {
    if (Date.now() - last >= everyMs) run()
  }
  const timer = setInterval(run, everyMs)
  page.addEventListener('visibilitychange', shown)
  return () => {
    clearInterval(timer)
    page.removeEventListener('visibilitychange', shown)
  }
}
