// What the CLI of a chat is doing, from its three witnesses: the status its
// terminal prints (OSC), the turns and composer states its mod reports, and the
// panel its input screen shows. The control (session-cli-control.ts) asks and
// acts; only the reports below change the state.
import type { CliModTransport } from './cli-mod-transport'
import type { ProgramStatus } from './program-status'
import { SubmittedLine } from './submitted-line'
import type { TerminalInputScreen } from './terminal-input-screen'
import { TurnPairing } from './turn-pairing'

type InputState = Parameters<CliModTransport['onInputState']>[0]

export class CliState {
  osc: ProgramStatus | undefined
  startRefused = false
  turnId: string | null = null
  readonly line = new SubmittedLine()
  private readonly turns = new TurnPairing()
  private compacting = false
  private modReady = false
  private modDialog = false // The mod's last word on the composer: a dialog is open. It reports changes only.

  constructor(
    private readonly mod: CliModTransport | undefined,
    private readonly inputScreen: TerminalInputScreen | undefined,
    /** What the buttons of a shown dialog refer to is no longer there. */
    private readonly dialogChanged: () => void,
  ) {}

  get screen() {
    return this.inputScreen?.current
  }

  get blocked(): boolean {
    return this.osc === 'blocked'
  }

  get shown() {
    return { blocked: this.blocked, working: this.working(), idle: this.osc === 'idle' }
  }

  get turnEnded(): boolean {
    return this.osc === 'done' || this.osc === 'error'
  }

  /** The mod answers and has reported its turn. */
  get hasMod(): boolean {
    return !!this.mod?.healthy() && this.modReady
  }

  modTurnWorking(): boolean {
    return this.turns.open(this.turnId)
  }

  /** A turn, or work the terminal reports without one (/compact, a shell line). */
  working(): boolean {
    return this.modTurnWorking() || this.osc === 'working'
  }

  busy(): boolean {
    // OSC is synchronous with PTY output; the mod heartbeat can arrive later.
    return this.screen?.kind === 'panel' || this.working() || this.blocked
  }

  /** What keeps the CLI from a message, in the mod's terms. */
  work(): 'turn' | 'command' | 'compacting' | undefined {
    return !this.busy() ? undefined : !this.modTurnWorking() ? 'command' : this.compacting ? 'compacting' : 'turn'
  }

  authoritative(): boolean {
    return this.hasMod || this.osc !== undefined
  }

  /** Last turn start confirmed idle by the terminal, without the mod; 0: the saved transcript decides. */
  safeRestartSince(): number | undefined {
    if (this.line.awaitsPrompt || this.busy() || (this.osc !== 'idle' && this.osc !== 'done')) return undefined
    return this.line.turnAt
  }

  /** A driver-owned startup panel can cover the prompt while the CLI is
   * explicitly idle. Never infer this from a missing status or an empty queue. */
  idleBeforeInput(): boolean {
    return this.osc === 'idle' && !this.line.typed && !this.modTurnWorking()
  }

  pristinePrompt(): boolean {
    return !this.line.typed && !this.busy() && this.osc !== 'error'
  }

  refuseStart(): void {
    this.startRefused = true
    this.osc = 'blocked'
  }

  /** The terminal's status. False: it says nothing about this process now. */
  terminalReported(state: ProgramStatus, beforeChange: () => void): boolean {
    if (this.startRefused || (this.modReady && this.turns.leftover(state, this.turnId, this.osc))) return false
    if (state !== this.osc) this.dialogChanged()
    beforeChange()
    if (state === 'working') this.line.turnStarted()
    this.turns.status(state, this.turnId)
    if (state === 'idle' || state === 'done' || state === 'error') this.line.awaitsPrompt = false
    this.osc = state === 'clear' ? undefined : this.modDialog && state !== 'working' ? 'blocked' : state
    return true
  }

  /** The mod's word on the composer. False: it is about a turn that is over. */
  composerReported(state: InputState): boolean {
    // Read before the turn ended and reported after it: the turn is over.
    const inTurn = state === 'turn' || state === 'compacting'
    if (inTurn && this.turnId === null) return false
    this.compacting = state === 'compacting'
    this.modDialog = state === 'dialog'
    const next = this.modDialog ? 'blocked' : state === 'ready' ? 'idle' : 'working'
    if (inTurn) this.line.turnStarted()
    if (this.osc !== next) this.dialogChanged()
    this.osc = next
    this.line.modReported(state, () => this.busy())
    return true
  }

  /** The mod's turn, null between turns. False: nothing new. `onReady` runs
   *  once the mod has answered for the first time. */
  turnReported(turnId: string | null, onReady?: () => void): boolean {
    const changed = turnId !== this.turnId
    const becameReady = !this.modReady
    this.modReady = true
    this.turnId = turnId
    if (becameReady) onReady?.()
    if (changed && turnId !== null) this.line.turnStarted()
    if (!changed && !becameReady) return false
    this.turns.turn(turnId, this.osc)
    // A blocked report of the previous turn cannot survive a boundary, a panel that is still open does.
    if (changed && this.blocked) {
      this.dialogChanged()
      if (!this.modDialog) this.osc = undefined
    }
    return true
  }

  /** The mod stopped answering; its turn is unknown from here on. */
  modLost(onLost?: () => void): void {
    this.modReady = this.modDialog = false
    onLost?.()
    this.turnId = null
    this.turns.reset()
  }
}
