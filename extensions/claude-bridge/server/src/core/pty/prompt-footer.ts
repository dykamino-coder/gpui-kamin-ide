// Whether a full-screen CLI's input prompt takes a typed line now, read from
// the key hint on its last screen line. agy 1.5.20 (live 02.12) shows
// "? for shortcuts" under its prompt and replaces that line while anything
// else owns the keys: "esc to cancel" during a turn or under its command menu,
// "↑/↓ … esc Exit/Close" in a panel or picker. Its renderer repaints a line
// only when it changes, so each such switch reaches the output again.
import { stripVTControlCharacters } from 'node:util'

/** Hold this long after the prompt hint came back: a picker a command opens
 *  may follow the hint the command menu left behind. */
const SETTLE_MS = 300
/** Raw output kept across chunks: a hint split between two of them still counts. */
const CARRY = 96

export class PromptFooter {
  private carry = ''
  private shown = false
  private shownAt = 0
  private navigating = false

  constructor(
    private readonly prompt: string,
    /** A hint of anything else that takes the keys (global flag not needed). */
    private readonly elsewhere: RegExp,
    /** Those of a menu, panel or picker, where arrows move a selection. */
    private readonly navigation?: RegExp,
  ) {}

  output(data: string): void {
    const before = stripVTControlCharacters(this.carry).length
    const text = stripVTControlCharacters(this.carry + data)
    this.carry = (this.carry + data).slice(-CARRY)
    const prompt = text.lastIndexOf(this.prompt)
    let other = -1
    let hint = ''
    for (const match of text.matchAll(new RegExp(this.elsewhere.source, 'g'))) {
      other = match.index
      hint = match[0]
    }
    // Only a hint this chunk completed is news; the carried part was counted.
    const newPrompt = prompt >= 0 && prompt + this.prompt.length > before ? prompt : -1
    const newOther = other >= 0 && other + 1 > before ? other : -1
    if (newPrompt < 0 && newOther < 0) return
    if (newPrompt > newOther) {
      this.shown = true
      this.shownAt = Date.now()
      this.navigating = false
    } else {
      this.shown = false
      this.navigating = !!this.navigation?.test(hint)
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
}
