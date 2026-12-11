import { TerminalInputScreen, type TerminalInputGrammar } from './terminal-input-screen'

const SETTLE_MS = 300
export const PROMPT_QUIET_MS = 1500
/** The longest pause between two repaint requests of one wait. */
export const REPAINT_MAX_GAP_MS = 30_000

export interface PromptFooterOptions {
  grammar: TerminalInputGrammar
  screen?: TerminalInputScreen
  redraw?: () => void
}

/** Queue admission and navigation consume the same retained input surface.
 * Silence can request a repaint, but never establishes readiness by itself. */
export class PromptFooter {
  readonly screen: TerminalInputScreen
  private shownAt = 0
  private lastOutputAt = 0
  private redrawnAt = 0
  private redraws = 0
  private revision = -1
  private unsubscribe: () => void

  constructor(private readonly options: PromptFooterOptions) {
    this.screen = options.screen ?? new TerminalInputScreen(options.grammar)
    this.unsubscribe = this.screen.subscribe((facts) => {
      if (facts.revision === this.revision) return
      this.revision = facts.revision
      if (facts.kind === 'composer') {
        this.shownAt = Date.now()
        // The prompt came back: the next wait starts its repaints afresh.
        this.redraws = 0
      }
    })
  }

  resize(cols: number, rows: number): void {
    this.screen.resize(cols, rows)
  }

  dispose(): void {
    this.unsubscribe()
    if (!this.options.screen) this.screen.dispose()
  }

  output(data: string): void {
    this.lastOutputAt = Date.now()
    this.screen.output(data)
  }

  refresh(): void {
    this.screen.refresh()
  }

  arrowsNavigate(): boolean {
    return this.screen.current.kind === 'panel'
  }

  ready(since: number, urgent = false): boolean {
    const surface = this.screen.current
    return (
      surface.complete === true &&
      ((urgent && surface.kind === 'busy') ||
        (surface.kind === 'composer' && this.shownAt > since && Date.now() - this.shownAt >= SETTLE_MS))
    )
  }

  wait(since: number, urgent = false, turnEnded = false): string | undefined {
    if (this.ready(since, urgent)) return undefined
    this.requestRepaint(since, turnEnded)
    if (this.arrowsNavigate()) return 'the console shows a menu, panel or picker; close it there (Esc)'
    if (this.screen.current.kind === 'busy') return 'the console is busy'
    return 'its prompt has not come back yet'
  }

  /** A quiet console whose prompt is not known to be back is asked to paint
   * itself again: a CLI repaints only the rows it changed, and those alone do
   * not prove the editor. A running turn and an open panel are known states:
   * a repaint cannot return the prompt from them and would resize the console
   * under a picker, so the request is kept for the time the prompt is due.
   * An authoritative turn ending can leave an old busy footer behind: request
   * a fresh frame, but still require its composer before admitting input.
   * The answer to a request is output too: each next request waits twice as
   * long, so a prompt that stays away costs a bounded number of repaints. */
  private requestRepaint(since: number, turnEnded: boolean): void {
    const surface = this.screen.current
    if (surface.complete === true && (surface.kind === 'panel' || (surface.kind === 'busy' && !turnEnded))) return
    const now = Date.now()
    if (now - Math.max(this.lastOutputAt, since) < PROMPT_QUIET_MS) return
    const gap = Math.min(PROMPT_QUIET_MS * 2 ** this.redraws, REPAINT_MAX_GAP_MS)
    if (this.redraws > 0 && now - this.redrawnAt < gap) return
    this.redraws++
    this.redrawnAt = now
    this.options.redraw?.()
  }
}
