import { bindModReadiness } from './cli-mod-readiness'
import { ChatReadiness } from './chat-readiness'
import { bindSessionInputReadiness } from './session-input-guard'
import type { CliControlOptions } from './cli-control-options'
import { receiptWindow, submissionReceiptIds } from './submission-receipts'
import type { PtySession } from '../types/pty'
import { sendToClient } from './session-io'
import { needsTerminalDelivery } from './terminal-delivery-policy'
import { terminalDelivery } from './terminal-delivery'
import { modTerminalDelivery } from './mod-terminal-delivery'
import {
  getSessionInputSnapshot,
  isTerminalResponseInput,
  reconcileSessionInputSurface,
  sessionInputPanelOpen,
  setSessionPromptReady,
  submitCoordinatedText,
  writeCoordinatedInput,
} from './session-input-coordinator'
import { ProgramStatusParser, type ProgramStatus } from './program-status'
import { CliSubmissions, type CarriedSubmission, type PrepareSubmission } from './cli-submissions'
import { closeTerminalCommands, refuseTerminalCommand } from './terminal-command-receipts'
import { terminalCommandPromptReady } from './terminal-command-prompt'
import type { CliModTransport } from './cli-mod-transport'
import { CliModLink } from './cli-mod-link'
import { lifecycleLog } from '../logging/lifecycle'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { TerminalInputScreen } from './terminal-input-screen'
import { replayLocalCommands } from './local-command-responses'
import { inputActivity } from './input-activity'
import { sessionPolicyChanged } from './session-use'
import { controls } from './cli-control-registry'
import { CliDialog } from './cli-dialog'
import { SubmittedLine } from './submitted-line'
import { notWaiting } from './submission-cut-in'
import { TurnInterrupt } from './turn-interrupt'
import { TurnPairing } from './turn-pairing'
export { sessionCliControl, returnSessionQueue } from './cli-control-registry'
import { returnPreparing } from './submission-expansion'
export { needsTerminalDelivery } from './terminal-delivery-policy'
export class SessionCliControl {
  readonly parser: ProgramStatusParser
  private osc: ProgramStatus | undefined
  private startRefused = false
  private readonly turns = new TurnPairing()
  private compacting = false
  private turnId: string | null = null
  private readonly stop: TurnInterrupt
  private modReady = false
  private modDialog = false // The mod's last word on the composer: a dialog is open. It reports changes only.
  private readonly line = new SubmittedLine()
  private readonly readiness = new ChatReadiness()
  private readonly dialog: CliDialog
  private submissions?: CliSubmissions
  /** Bridge's own queue takes every message with an id (terminal-delivery.ts). */
  private readonly holdQueue: boolean
  private disposeScreen?: () => void
  private inputScreen?: TerminalInputScreen
  private link?: CliModLink
  constructor(
    private readonly session: PtySession,
    private readonly mod?: CliModTransport,
    onCapabilitiesChanged?: () => void,
    /** For a CLI with nativeStatus but no mod, Bridge queues every message (terminal-delivery.ts).
     *  `promptWait(since, turnEnded)` explains why the prompt cannot take input or has not returned since
     *  Bridge's last hand-off. `turnEnded` permits stale-screen recovery, never input without a prompt. */
    options: CliControlOptions = {},
  ) {
    controls.set(session, this)
    this.dialog = new CliDialog(
      session,
      () => ({ blocked: this.osc === 'blocked', panel: this.inputScreen?.current.kind === 'panel' }),
      () => this.submissions?.refreshDialog(),
    )
    this.stop = new TurnInterrupt({
      working: () => this.working() || (!mod && this.osc === 'blocked'),
      turn: () => (mod?.healthy() && this.modReady ? this.turnId : undefined),
      abort: (turnId, refused) => mod?.abort(turnId, refused) ?? false,
      key: () => {
        this.rawInput('\x03')
        session.onUserInterrupt?.()
        writeCoordinatedInput(session, '\x03')
      },
      changed: () => inputActivity(session),
      keyed: () => refuseTerminalCommand(session, 'compact', 'Compaction was stopped before it finished.'),
    })
    this.inputScreen = options.inputScreen
    if (this.inputScreen) {
      let previous = this.inputScreen.current.kind
      session.arrowsNavigate = () => this.inputScreen!.current.kind === 'panel'
      this.disposeScreen = this.inputScreen.subscribe((facts) => {
        reconcileSessionInputSurface(session, facts)
        // A repaint is no lifecycle event: publish only an ownership transition (first paint is no turn boundary).
        const changed = previous !== facts.kind
        const owned = previous === 'panel' || previous === 'busy' || facts.kind === 'panel' || facts.kind === 'busy'
        const panel = previous === 'panel' || facts.kind === 'panel'
        previous = facts.kind
        this.line.screenChanged(facts, () => this.busy())
        if (changed && panel) this.dialog.changed()
        if (changed && owned) this.snapshot()
        // A panel the CLI shows only on its screen holds the queue like a
        // reported dialog: the waiting question gets (or loses) its close action.
        if (changed && panel) this.submissions?.refreshDialog()
        inputActivity(session)
      })
    }
    const promptWait =
      options.promptWait &&
      ((since: number) => this.stop.note() ?? options.promptWait!(since, this.osc === 'done' || this.osc === 'error'))
    bindSessionInputReadiness(session, options, () => this.osc)

    this.parser = new ProgramStatusParser(
      (state) => this.nativeStatus(state),
      () => session.pty.write('\x1b]7501;?\x1b\\'),
      options.programStatusApp,
    )
    this.holdQueue = !mod && !!options.holdQueue
    const turns = [() => this.busy(), () => this.stop.request(), () => this.dialog.epoch(), this.stop] as const
    if (this.holdQueue)
      this.submissions = new CliSubmissions(
        session,
        terminalDelivery(session, promptWait, options, {
          blocked: () => this.osc === 'blocked',
          waiting: (why) => this.submissions?.waiting(why),
        }),
        ...turns,
      )
    if (mod) {
      // A replaced PTY can exit after its successor has taken over the same socket.
      const ownsTerminal = () => session.state === 'running' && !session.isRestarting
      mod.terminalDelivery = modTerminalDelivery(session, () => this.osc === 'blocked')
      bindModReadiness(
        mod,
        () => this.osc,
        () => (!this.busy() ? undefined : !this.modTurnWorking() ? 'command' : this.compacting ? 'compacting' : 'turn'),
        this.stop,
      )
      mod.onInputState = (state) => {
        if (!ownsTerminal()) return
        // Read before the turn ended and reported after it: the turn is over.
        const inTurn = state === 'turn' || state === 'compacting'
        if (inTurn && this.turnId === null) return
        this.compacting = state === 'compacting'
        this.modDialog = state === 'dialog'
        const next = this.modDialog ? 'blocked' : state === 'ready' ? 'idle' : 'working'
        if (inTurn) this.line.turnStarted()
        if (this.osc !== next) this.dialog.changed()
        this.osc = next
        this.line.modReported(state, () => this.busy())
        this.submissions?.waiting(state === 'ready' ? undefined : mod.promptWait?.(0))
        this.snapshot()
      }
      this.link = new CliModLink(session, ownsTerminal)
      this.submissions = new CliSubmissions(session, mod, ...turns)
      mod.onTurn = (turnId, submissionId) => {
        if (!ownsTerminal()) return
        this.link!.contact()
        const changed = turnId !== this.turnId
        const becameReady = !this.modReady
        this.modReady = true
        this.turnId = turnId
        if (becameReady) onCapabilitiesChanged?.()
        if (changed && turnId !== null) this.line.turnStarted()
        if (changed || becameReady) {
          this.turns.turn(turnId, this.osc)
          // A blocked report of the previous turn cannot survive a boundary, a panel that is still open does.
          if (changed && this.osc === 'blocked') {
            this.dialog.changed()
            if (!this.modDialog) this.osc = undefined
          }
          this.snapshot()
        }
        this.submissions!.halt.turn(turnId, submissionId)
      }
      mod.onUnavailable = (since) => {
        if (!ownsTerminal()) return
        this.modReady = this.modDialog = false
        onCapabilitiesChanged?.()
        this.turnId = null
        this.turns.reset()
        this.snapshot()
        this.link!.lost(since)
      }
      mod.onUncertain = (submissionId, rejected) => {
        if (!ownsTerminal()) return
        // The message's own row says so in the chat.
        this.submissions?.uncertain(submissionId, rejected)
        lifecycleLog(rejected ? 'cli_mod_turned_away' : 'cli_mod_unconfirmed', { sessionId: session.id })
      }
    }
  }

  /** The CLI is exiting. Keep input blocked without asking the user to answer a dialog. */
  refuseStartup(reason: string): void {
    this.startRefused = true
    this.osc = 'blocked'
    this.snapshot()
    this.returnQueue(false, reason)
  }

  nativeStatus(state: ProgramStatus): void {
    if (this.startRefused || (this.modReady && this.turns.leftover(state, this.turnId, this.osc))) return
    if (state !== this.osc) this.dialog.changed()
    terminalCommandPromptReady(this.session, state, () => this.working())
    if (state === 'working') this.line.turnStarted()
    this.turns.status(state, this.turnId)
    if (state === 'idle' || state === 'done' || state === 'error') this.line.awaitsPrompt = false
    this.osc = state === 'clear' ? undefined : this.modDialog && state !== 'working' ? 'blocked' : state
    this.snapshot()
  }

  private modTurnWorking(): boolean {
    return this.turns.open(this.turnId)
  }

  /** A turn, or work the terminal reports without one (/compact, a shell line). */
  private working(): boolean {
    return this.modTurnWorking() || this.osc === 'working'
  }

  busy(): boolean {
    // OSC is synchronous with PTY output; the mod heartbeat can arrive later.
    return this.inputScreen?.current.kind === 'panel' || this.working() || this.osc === 'blocked'
  }

  /** Without mod or OSC, a missing hook-driven prompt still counts as work. */
  liveWork(): 'turn' | 'submission' | 'status-unknown' | null {
    if (this.authoritative()) {
      if (this.busy()) return 'turn'
    } else if (!getSessionInputSnapshot(this.session).promptReady) return 'status-unknown'
    if (this.submissions?.pending()) return 'submission'
    return null
  }

  /** Typed input requires the configured mod or, without one, a visible prompt. */
  inputReady(): boolean {
    return (
      this.inputScreen?.current.kind !== 'panel' &&
      (this.mod ? this.mod.healthy() : getSessionInputSnapshot(this.session).promptReady)
    )
  }

  pinnedModReady(): boolean {
    return !!this.mod?.healthy() && this.modReady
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

  /** A line (Enter) was written to the CLI by the user or Bridge in this process. */
  inputSubmitted(): boolean {
    return this.line.submitted
  }

  authoritative(): boolean {
    return !!(this.mod?.healthy() && this.modReady) || this.osc !== undefined
  }

  snapshot(): void {
    this.stop.settle()
    inputActivity(this.session)
    sessionPolicyChanged(this.session.id)
    const hasMod = !!this.mod?.healthy() && this.modReady
    sendToClient(this.session.ws, {
      type: 'session:submission',
      sessionId: this.session.id,
      id: '',
      capable: (this.mod ? hasMod : !!this.submissions) && (this.submissions?.capable ?? true),
      receiptWindow: receiptWindow(this.session),
    })
    if (!hasMod && this.osc === undefined) return
    const [screen, turnOpen, startRefused] = [this.inputScreen?.current.kind, this.modTurnWorking(), this.startRefused]
    const facts = { turnOpen, terminal: this.osc, screen, hasMod, startRefused }
    const { waiting, isWorking, promptReady } = this.readiness.read(this.session.id, facts)
    setSessionPromptReady(this.session, promptReady)
    sendToClient(this.session.ws, {
      type: 'session:activity',
      sessionId: this.session.id,
      hookDriven: true,
      isWorking,
      waiting,
      // The chat queue accepts the first message while the terminal guard still waits for a composer.
      promptReady: promptReady || (this.holdQueue && screen === 'busy' && this.pristinePrompt()),
      rawTitle: '',
      cliMod: hasMod,
    })
  }

  replay(): void {
    this.link?.publish()
    this.snapshot()
    // Reattach publishes the shared receipt registry once, after control state.
    // Queue and terminal lifecycles already write their live outcomes there.
    const localIds = replayLocalCommands(this.session)
    sendToClient(this.session.ws, {
      type: 'session:submission',
      sessionId: this.session.id,
      id: '',
      known: [...new Set([...(this.submissions?.ids() ?? []), ...localIds, ...submissionReceiptIds(this.session)])],
      receiptWindow: receiptWindow(this.session),
    })
  }

  rawInput(data: string): void {
    // Up can withdraw a native queued item without an addressed receipt. Stop
    // correlating this process rather than attach a later UUID to the wrong ID.
    if (!isTerminalResponseInput(data)) {
      this.dialog.changed()
      this.line.typed = true
    }
    if (data.includes('\r') || data.includes('\n')) this.line.written(this.inputScreen?.current)
    this.submissions?.rawInput(data)
  }

  /** A console dialog or picker owns a console Escape. Otherwise return this session's queue. */
  returnQueue(fromConsole: boolean, warning?: string): string[] {
    if (fromConsole && (this.osc === 'blocked' || sessionInputPanelOpen(this.session))) return []
    const returned = this.submissions?.returnQueued(warning) ?? []
    return [...returned, ...returnPreparing(this.session, warning, this.startRefused ? 'all' : 'identified')]
  }

  output(): void {
    inputActivity(this.session)
  }

  /** Closes a dialog the CLI opened between turns. A dialog inside a turn (a
   *  permission question) is the turn's, which Stop interrupts as before. */
  closeIdleDialog(): boolean {
    return !this.working() && (!!this.mod || this.osc !== 'blocked') && this.dialog.close()
  }

  action(id: string, action: string, epoch?: string, origin = this.session.ws): string | undefined {
    if (action === 'close-dialog') {
      this.dialog.closeFor(id, !!this.submissions?.pendingId(id), epoch, origin)
      return
    }
    return this.submissions ? this.submissions.action(id, action) : notWaiting()
  }

  transcript(entries: readonly JsonlEntry[]): void {
    this.submissions?.transcript(entries)
  }

  handoff(): string[] {
    this.link?.close()
    return this.submissions?.handoff() ?? []
  }

  retire(): { moved: CarriedSubmission[]; returned: CarriedSubmission[] } {
    this.link?.close()
    const carried = this.submissions?.retire() ?? { moved: [], returned: [] }
    closeTerminalCommands(this.session)
    return carried
  }

  close(): void {
    this.link?.close()
    this.stop.close()
    this.disposeScreen?.()
    this.submissions?.close()
    closeTerminalCommands(this.session)
    controls.delete(this.session)
    inputActivity(this.session)
  }

  /** `text` goes to the CLI; `userText` is what the user wrote (receipts,
   *  routing): a hidden history block may quote a command or a mention. */
  submit(text: string, submissionId?: string, userText = text, prepare?: PrepareSubmission): boolean {
    this.line.written(this.inputScreen?.current)
    // Commands, mentions and attachments too: the queue types them at the
    // CLI's prompt in the user's order, never into the CLI's own queue.
    if (submissionId && (this.holdQueue || this.mod))
      return this.submissions!.submit(submissionId, text, userText, prepare)
    const input = getSessionInputSnapshot(this.session)
    // Engine submit intentionally does not expand mentions, pastes or native commands.
    if (
      needsTerminalDelivery(userText) ||
      (!submissionId &&
        (input.rawInputDirty || input.activeKind || input.queuedSubmissions || input.pendingMaintenance.length))
    )
      return false
    if (submissionId) return this.submissions?.submit(submissionId, text, userText, prepare) ?? false
    // Older clients retain native mid-turn semantics, including their queue mirror.
    if (this.busy()) return false
    const prepared = prepare?.()
    const engineText = prepared?.text ?? text
    return (
      this.mod?.submit(
        engineText,
        () =>
          submitCoordinatedText(this.session, engineText, (sent) => {
            if (sent) prepared?.accepted()
          }),
        undefined,
        prepared?.accepted,
      ) ?? false
    )
  }

  replaySubmission(id: string): boolean {
    return this.submissions?.replayId(id) ?? false
  }

  /** Ends what the CLI does (turn-interrupt.ts) or stops the message on its way (submission-stop.ts).
   *  False: nothing to interrupt. */
  interrupt(): boolean {
    return (this.turnId === null && !!this.submissions?.halt.request()) || this.stop.request()
  }

  /** A message is between Bridge's queue and its turn. */
  readonly delivering = () => !!this.submissions?.halt.going

  /** Another press for work that has just ended: the key would reach the idle
   *  prompt, and an abort the turn of the message that was next. */
  justInterrupted(): boolean {
    return this.stop.justEnded()
  }
}
