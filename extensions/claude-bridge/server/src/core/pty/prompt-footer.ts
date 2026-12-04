// Whether a full-screen CLI's input prompt takes a typed line now, read from
// the key hint on its last screen line. agy 1.5.20 (live 02.12) shows
// "? for shortcuts" under its prompt and replaces that line while anything
// else owns the keys: "esc to cancel" during a turn or under its command menu,
// "↑/↓ Navigate … esc Exit/Close" in a panel or picker. Its renderer repaints a
// line only when it changes, so each such switch reaches the output again.
//
// A command whose output leaves the footer line unchanged (agy repaints
// nothing there) would leave the prompt's return unseen. So once the screen
// stays quiet after a hand-off, the tracker asks the CLI to repaint (a resize
// redraws its whole screen, the footer last) and reads the footer again; a
// only a complete prompt footer releases the previous owner of the keys.
import { stripVTControlCharacters } from 'node:util'
import headless from '@xterm/headless'
import { terminalFrame, type TerminalCursor } from './terminal-frame'

/** Hold this long after the prompt hint came back: a picker a command opens
 *  may follow the hint the command menu left behind. */
const SETTLE_MS = 300
/** Raw output kept across chunks: a hint split between two of them still counts. */
const CARRY = 96
/** Screen silence after which the footer is asked for again. */
export const PROMPT_QUIET_MS = 1500

export interface PromptFooterOptions {
  /** The prompt's hint on the footer line. */
  prompt: string
  /** A hint of anything else that takes the keys. */
  elsewhere: RegExp
  /** Those of a menu, panel or picker, where arrows move a selection. */
  navigation?: RegExp
  /** A structural prompt frame supplies only its footer, excluding history.
   * Alternate-screen panels own the keys until the normal prompt returns. */
  frame?: (lines: readonly string[], cursor: TerminalCursor) => readonly string[] | undefined
  /** Make the CLI repaint its screen (the watchdog's request). */
  redraw?: () => void
  /** The watchdog took a quiet screen for the prompt (diagnostics). */
  assumed?: (detail: { since: number; redrawn: boolean }) => void
}

export class PromptFooter {
  private carry = ''
  private shown = false
  private shownAt = 0
  private navigating = false
  /** The last hint of something else taking the keys, and when it came. */
  private hint = ''
  private lastOutputAt = 0
  private redrawnAt = 0
  /** The hand-off a repaint was asked for (once each). */
  private redrawnFor = -1
  /** The hand-off the watchdog took a quiet screen as the prompt for. */
  private assumedFor = -1
  private terminal?: headless.Terminal

  constructor(private readonly options: PromptFooterOptions) {
    if (options.frame)
      this.terminal = new headless.Terminal({ cols: 120, rows: 80, scrollback: 0, allowProposedApi: true })
  }

  resize(cols: number, rows: number): void {
    this.terminal?.resize(cols, rows)
  }

  dispose(): void {
    this.terminal?.dispose()
  }

  output(data: string): void {
    this.lastOutputAt = Date.now()
    if (this.terminal) {
      this.terminal.write(data, () => {
        const buffer = this.terminal!.buffer.active
        if (buffer.type === 'alternate') {
          this.shown = false
          this.navigating = true
          this.hint = 'alternate-screen panel'
          return
        }
        const { lines, cursor } = terminalFrame(this.terminal!)
        const footer = this.options.frame!(lines, cursor)
        // An incomplete redraw revokes the previous frame's readiness.
        this.shown = false
        // Alternate-screen ownership ends with that screen, even when the
        // normal composer has not finished repainting. Readiness stays false.
        this.navigating = false
        this.hint = ''
        if (!footer) return
        const text = footer.join('\n')
        const other = text.match(this.options.elsewhere)?.[0]
        this.shown = !other
        this.shownAt = Date.now()
        this.hint = other ?? ''
        this.navigating = !!other && !!this.options.navigation?.test(other)
      })
      return
    }
    const before = stripVTControlCharacters(this.carry).length
    const text = stripVTControlCharacters(this.carry + data)
    // Positioning and erasure start a fresh screen line without CRLF.
    const framed = stripVTControlCharacters((this.carry + data).replace(/\x1b\[[\d;]*[HfGK]/g, '\n'))
    this.carry = (this.carry + data).slice(-CARRY)
    const candidate = framed.lastIndexOf(this.options.prompt)
    const prefix = framed.slice(framed.lastIndexOf('\n', candidate) + 1, candidate)
    const prompt = candidate >= 0 && /^[ \t\r>?]*$/.test(prefix) ? text.lastIndexOf(this.options.prompt) : -1
    let other = -1
    let hint = ''
    let navigation = ''
    for (const match of text.matchAll(new RegExp(this.options.elsewhere.source, 'g'))) {
      if (match.index + match[0].length <= before) continue
      other = match.index
      hint = match[0]
      if (this.options.navigation?.test(hint)) navigation = hint
    }
    // Only a hint this chunk completed is news; the carried part was counted.
    const newPrompt = prompt >= 0 && prompt + this.options.prompt.length > before ? prompt : -1
    const newOther = other
    if (newPrompt < 0 && newOther < 0) return
    this.assumedFor = -1
    if (newPrompt > newOther) {
      this.shown = true
      this.shownAt = Date.now()
      this.navigating = false
      this.hint = ''
    } else {
      this.shown = false
      this.hint = navigation || hint
      this.navigating = !!navigation || this.navigating
    }
  }

  /** A menu, panel or picker has the keys: arrows move its selection, not
   *  the prompt's history. */
  arrowsNavigate(): boolean {
    return this.navigating
  }

  /** The prompt hint is on screen, came back after `since` and has settled. */
  ready(since: number): boolean {
    return this.shown && this.shownAt > since && Date.now() - this.shownAt >= SETTLE_MS
  }

  /** Why the prompt does not take a line yet after the hand-off at `since`,
   *  or undefined once it does. Called while the CLI reports no turn. */
  wait(since: number): string | undefined {
    if (this.ready(since) || this.assumedFor === since) return undefined
    const now = Date.now()
    const quiet = now - Math.max(this.lastOutputAt, since) >= PROMPT_QUIET_MS
    if (quiet && this.redrawnFor !== since) {
      // Ask for the footer again; its answer is read like any other output.
      this.redrawnFor = since
      this.redrawnAt = now
      this.options.redraw?.()
    }
    if (this.navigating) return `the console shows a menu, panel or picker ("${this.hint}"); close it there (Esc)`
    if (this.hint) return `the console shows "${this.hint}"`
    return 'its prompt has not come back yet'
  }
}
