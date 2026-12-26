import type { TerminalInputScreen } from './terminal-input-screen'

type ScreenFacts = TerminalInputScreen['current']

/** The last line written to a CLI, and whether the CLI is done with it. */
export class SubmittedLine {
  /** The person or Bridge typed something into this process. */
  typed = false
  /** When the line was written; 0: none in this process. */
  private at = 0
  /** When the line that started the latest turn was written (0: none in this
   *  process). A line the CLI answered without a turn (a local command such as
   *  /mcp) leaves it as it was: there is no reply of its to wait for. */
  turnAt = 0
  /** The prompt has not come back since. */
  awaitsPrompt = false
  /** The input screen's panel counters when the line was written. */
  private screen = { panel: 0, returned: 0 }
  /** The CLI reported a dialog of its own after the line was written. */
  private openedDialog = false

  written(facts: ScreenFacts | undefined): void {
    this.typed = true
    this.at = Date.now()
    this.awaitsPrompt = true
    this.openedDialog = false
    this.screen = { panel: facts?.panel ?? 0, returned: facts?.returned ?? 0 }
  }

  /** A line (Enter) was written to the CLI by the user or Bridge in this process. */
  get submitted(): boolean {
    return this.at > 0
  }

  turnStarted(): void {
    this.turnAt = this.at
  }

  /** The line opened a panel of the CLI's own (a local command) and the empty
   *  prompt is back without a turn: the CLI is no longer busy with it. */
  screenChanged(facts: ScreenFacts, busy: () => boolean): void {
    if (!this.awaitsPrompt || facts.kind !== 'composer' || facts.draft !== '') return
    if (facts.panel > this.screen.panel && facts.returned > this.screen.returned && !busy()) this.awaitsPrompt = false
  }

  /** The CLI's own word on a line that opened its dialog (a local command such
   *  as /mcp, whatever its screen looks like): its composer takes input again
   *  and no turn began, so the CLI is back from that line. */
  modReported(state: string, busy: () => boolean): void {
    if (!this.awaitsPrompt) return
    if (state === 'dialog') this.openedDialog = true
    const startedTurn = this.submitted && this.turnAt === this.at
    if (state === 'ready' && this.openedDialog && !startedTurn && !busy()) this.awaitsPrompt = false
  }
}
