// When a console that was empty is shown. An empty black panel reads as frozen, so
// what stands in its place goes only for a screen with text on it: a bare cursor
// move does not count. And only for a whole one: a CLI draws its first screen for
// the width it was started with and again for the width of this page, and the
// server asks a running one to repaint, 150 ms apart. Between the two the lines
// are torn.
import type { Terminal } from '@xterm/xterm'

const RESTS_MS = 200
/** A CLI at work never rests. */
const LONGEST_MS = 600

function hasText(term: Terminal): boolean {
  const buffer = term.buffer.active
  for (let i = 0; i < buffer.length; i++) {
    if (buffer.getLine(i)?.translateToString(true).trim()) return true
  }
  return false
}

/** `whole`: nothing will be drawn again, as in a log or a screen this page had
 *  already. Returns the end of the watch. */
export function whenFirstScreenRests(term: Terminal, whole: () => boolean, show: () => void): () => void {
  let since: number | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const end = (): void => {
    clearTimeout(timer)
    parsed.dispose()
  }
  const parsed = term.onWriteParsed(() => {
    if (!hasText(term)) return
    const now = performance.now()
    since ??= now
    clearTimeout(timer)
    const ready = (): void => { end(); show() }
    const wait = whole() ? 0 : Math.min(RESTS_MS, since + LONGEST_MS - now)
    if (wait <= 0) ready()
    else timer = setTimeout(ready, wait)
  })
  return end
}
