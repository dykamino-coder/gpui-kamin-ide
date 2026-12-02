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
// screen that stays quiet with no other hint after that is the prompt.
import { stripVTControlCharacters } from 'node:util'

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

  constructor(private readonly options: PromptFooterOptions) {}

  output(data: string): void {
    this.lastOutputAt = Date.now()
    const before = stripVTControlCharacters(this.carry).length
    const text = stripVTControlCharacters(this.carry + data)
    this.carry = (this.carry + data).slice(-CARRY)
    const prompt = text.lastIndexOf(this.options.prompt)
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
      this.hint = ''
      this.navigating = false
      this.carry = ''
      this.options.redraw?.()
    } else if (quiet && !this.hint && now - this.redrawnAt >= PROMPT_QUIET_MS) {
      // Nothing but the prompt could have the keys: the screen is quiet and
      // shows no other hint, even after a repaint.
      this.assumedFor = since
      this.options.assumed?.({ since, redrawn: this.redrawnFor === since })
      return undefined
    }
    if (this.navigating) return `the console shows a menu, panel or picker ("${this.hint}"); close it there (Esc)`
    if (this.hint) return `the console shows "${this.hint}"`
    return 'its prompt has not come back yet'
  }
}
