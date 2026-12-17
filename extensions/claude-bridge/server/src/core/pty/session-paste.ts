import type { PtySession } from '../types/pty'
import type { InputSurface } from './terminal-input-screen'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.session-paste')

const ECHO_QUIET_MS = 80

/** PTY traffic can be unrelated to the paste (title, spinner, status bar).
 * The AGY screen is painted asynchronously, so inspect it after output settles.
 * A long paste can appear as a single placeholder instead of the literal text. */
export function waitForPaste(
  session: PtySession,
  screen: (() => InputSurface | undefined) | undefined,
  body: string,
  timeout: number,
  finish: (ready: boolean) => void,
): () => void {
  const before = screen?.()
  const rowBefore = screen && session.readPasteRow?.()
  let quiet: ReturnType<typeof setTimeout> | undefined
  let disposed = false
  const check = (deadline: boolean) => {
    if (disposed) return
    const current = screen?.()
    if (current && current.complete && current.revision > (before?.revision ?? -1)) {
      if (current.draft && current.draft !== before?.draft) return finish(true)
      // An explicitly empty editor is evidence against pressing Enter.
      if (deadline) finish(current.draft !== '')
      return
    }
    // agy 1.5.30 paints only the prompt row and erases the shortcuts
    // footer. Accept an exact echo or its counted multiline placeholder.
    if (screen && current?.kind === 'unknown') {
      const row = session.readPasteRow?.()
      if (row && row !== rowBefore) {
        if (row === body.trim()) return finish(true)
        const lines = /^\[Pasted text #\d+ \+(\d+) lines\]$/.exec(row)
        if (lines && body.includes('\n') && Number(lines[1]) === body.split('\n').length) return finish(true)
      }
    }
    // Some native redraws never produce a complete frame. Preserve the
    // bounded fallback for them; the caller rechecks ownership before Enter.
    if (!screen || deadline) finish(true)
  }
  const subscription = session.pty.onData(() => {
    if (disposed) return
    if (quiet) clearTimeout(quiet)
    quiet = setTimeout(() => check(false), ECHO_QUIET_MS)
  })
  const hard = setTimeout(() => check(true), timeout)
  return () => {
    disposed = true
    if (quiet) clearTimeout(quiet)
    clearTimeout(hard)
    subscription.dispose()
  }
}
