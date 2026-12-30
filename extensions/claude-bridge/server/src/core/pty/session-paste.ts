import { TERMINAL_COMMAND } from '../../shared/terminal-command'
import type { PtySession } from '../types/pty'
import type { InputSurface } from './terminal-input-screen'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.session-paste')

const ECHO_QUIET_MS = 80
/** The longest pause between two notices of one paste that stays unseen. */
const LATE_MAX_GAP_MS = 30_000

/** How long the composer may take to show a pasted text, with the pictures the CLI reads first. */
const SHOWN_MAX_MS = 10_000
export const NOT_SHOWN = 'Not sent: the CLI did not show the message in its composer in time.'

/** Calls `seen` once the composer shows the typed text with its pictures; answers how to stop waiting. */
export type WhenShown = (seen: () => void) => () => void

/** Whether the composer's row is this text: the text itself, however it is
 *  wrapped, or agy's placeholder that counts its lines. */
export function showsPaste(row: string, body: string): boolean {
  const plain = (value: string) => value.replace(/\s+/g, '')
  if (plain(row) === plain(body)) return true
  const lines = /^\[Pasted text #\d+ \+(\d+) lines\]$/.exec(row)
  return !!lines && body.includes('\n') && Number(lines[1]) === body.split('\n').length
}

/** A newly opened picker can only take our Enter for its own selected
 * completion. A footer without a selection does not establish ownership. */
export function ownsPaste(before?: InputSurface, now?: InputSurface, pasted?: string | false): boolean {
  if (!before || !now) return false
  if (before.panel === now.panel) return true
  return !!(
    pasted &&
    now.panel === before.panel + 1 &&
    now.kind === 'panel' &&
    now.complete &&
    now.draft === pasted.trim() &&
    now.completion &&
    TERMINAL_COMMAND.exec(pasted)?.[1] === now.completion.slice(1)
  )
}

/** Waits until the CLI took the paste. PTY traffic can be unrelated to it
 *  (title, spinner, status bar) and the AGY screen is painted asynchronously,
 *  so the screen is inspected after output settles.
 *
 *  With a screen only the screen decides: the text stands in the composer, or a
 *  panel took the focus. A loaded host can show it seconds later, so time never
 *  ends the wait; `late` says each time that it is still unseen. Without a
 *  screen any output, or `timeout`, is all there is to go by. */
export function waitForPaste(
  session: PtySession,
  screen: (() => InputSurface | undefined) | undefined,
  body: string,
  timeout: number,
  finish: (ready: boolean) => void,
  late: () => void = () => {},
): () => void {
  const before = screen?.()
  const rowBefore = screen && session.readPasteRow?.()
  let quiet: ReturnType<typeof setTimeout> | undefined
  let disposed = false
  /** Undefined while the screen does not tell. */
  const seen = (): boolean | undefined => {
    const current = screen?.()
    if (!current) return undefined
    if (current.panel !== before?.panel) return false
    if (current.complete && current.revision > (before?.revision ?? -1)) {
      const { draft } = current
      return (!!draft && (draft !== before?.draft || showsPaste(draft, body))) || undefined
    }
    // agy 1.5.30 paints only the prompt row and erases the shortcuts footer.
    const row = current.kind === 'unknown' ? session.readPasteRow?.() : undefined
    return (!!row && row !== rowBefore && showsPaste(row, body)) || undefined
  }
  const check = () => {
    if (disposed) return
    const ready = screen ? seen() : true
    if (ready !== undefined) finish(ready)
  }
  const overdue = (gap: number) => {
    check()
    if (disposed) return
    late()
    hard = setTimeout(() => overdue(Math.min(gap * 2, LATE_MAX_GAP_MS)), gap)
  }
  const subscription = session.pty.onData(() => {
    if (disposed) return
    if (quiet) clearTimeout(quiet)
    quiet = setTimeout(check, ECHO_QUIET_MS)
  })
  let hard = setTimeout(() => overdue(timeout * 2), timeout)
  return () => {
    disposed = true
    if (quiet) clearTimeout(quiet)
    clearTimeout(hard)
    subscription.dispose()
  }
}

/** Waits for the word of the CLI's module that the composer holds the text. */
export function waitUntilShown(
  whenShown: WhenShown,
  finish: (shown: boolean) => void,
  notShown?: () => void,
): () => void {
  const late = setTimeout(() => {
    notShown?.()
    finish(false)
  }, SHOWN_MAX_MS)
  const forget = whenShown(() => finish(true))
  return () => {
    clearTimeout(late)
    forget()
  }
}
