// What a CLI's console says about the chat: the spinner line and the window
// title, as the chat's activity and name.
import type { PtySession } from '../types/pty'
import { sessionCliControl } from './session-cli-control'
import { maintenanceLine } from './session-input-coordinator'
import { sendToClient } from './session-io'
import {
  ANSI_STRIP_CSI,
  ANSI_STRIP_OSC,
  OSC_TITLE_RE,
  SPIN_SCAN,
  STATUS_RE,
  STATUS_WINDOW,
} from './session-output-patterns'
import { publishSessionTitle } from './session-title-publication'
import { terminalTitle } from './title-author'

export function reportConsoleActivity(session: PtySession, data: string): void {
  // Fast path: chunks with no ESC byte (most token-by-token streams) skip
  // the strip+regex passes entirely. Even the cheapest regex sets up
  // capture state per chunk, and CLI emits 50+ chunks/s during a stream.
  if (data.indexOf('\x1b') === -1) return
  let statusText: string | undefined
  // Localized status scan. The CLI status line ("* Shenaniganing… (58s · ↓
  // 219 tokens)") lives in the terminal body (not the OSC title) and carries
  // a spinner glyph. Instead of ANSI-stripping the whole ~5KB chunk on every
  // frame, find spinner glyphs in the RAW chunk (a cheap char scan) and
  // strip+match only a small window around each — from the LAST (footer)
  // backward, since the status is the last/only spinner. Same STATUS_RE, same
  // result, a fraction of the strip work.
  const spinIdx: number[] = []
  let sp: RegExpExecArray | null
  SPIN_SCAN.lastIndex = 0
  while ((sp = SPIN_SCAN.exec(data)) !== null) spinIdx.push(sp.index)
  for (let k = spinIdx.length - 1; k >= 0; k--) {
    const window = data.slice(spinIdx[k]!, spinIdx[k]! + STATUS_WINDOW)
    // A status has an ellipsis and then a bracket: most glyphs have neither near them.
    const dots = window.indexOf('…')
    if (dots < 0 || window.indexOf('(', dots) < 0) continue
    const plain = window.replace(ANSI_STRIP_CSI, '').replace(ANSI_STRIP_OSC, '')
    const statusMatch = plain.match(STATUS_RE)
    if (statusMatch) {
      statusText = `${statusMatch[1]!.trim()} (${statusMatch[2]!.trim()})`
      break
    }
  }
  if (statusText && statusText !== session.lastStatusText) {
    session.lastStatusText = statusText
    // Emit a standalone activity event so the UI stays in sync even when the
    // OSC title hasn't changed (CLI updates OSC less often than the status
    // line, so without this the spinner text freezes on old data).
    if (!maintenanceLine(session) && !sessionCliControl(session)?.authoritative())
      sendToClient(session.ws, {
        type: 'session:activity',
        sessionId: session.id,
        rawTitle: statusText,
        isWorking: true,
      })
  }

  // OSC title — only run the regex when the chunk actually contains an
  // OSC introducer byte. Skips the whole branch on plain text streams.
  const oscMatch = data.indexOf('\x1b]') !== -1 ? data.match(OSC_TITLE_RE) : null
  if (oscMatch) {
    const rawOscTitle = (oscMatch[1] ?? '').trim()

    // ConPTY announces the executable before the CLI sets its own title.
    // It is neither a chat name nor a signal that a turn has started.
    if (/^(?:[a-z]:[\\/]|\\\\).+\.exe$/i.test(rawOscTitle)) return

    const isWorking = !!rawOscTitle && !rawOscTitle.startsWith('✳') && !rawOscTitle.startsWith('›')
    // Prefer the live CLI status line ("Shenaniganing… (58s · ↓ 219 tokens)")
    // when present — it's what the user sees in-terminal. Fall back to OSC title.
    const reportedTitle = isWorking ? (statusText ?? session.lastStatusText ?? rawOscTitle) : rawOscTitle
    if (rawOscTitle !== 'Claude Code' && !maintenanceLine(session) && !sessionCliControl(session)?.authoritative())
      sendToClient(session.ws, {
        type: 'session:activity',
        sessionId: session.id,
        rawTitle: reportedTitle,
        isWorking,
      })

    const parsedTitle = terminalTitle(session, rawOscTitle)
    if (parsedTitle) {
      publishSessionTitle(session, parsedTitle, 'osc')
    }
  }
}
