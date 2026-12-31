import { bindModReadiness } from './cli-mod-readiness'
import { bindSessionInputReadiness } from './session-input-guard'
import type { CliControlOptions } from './cli-control-options'
import { publishReceiptWindow } from './receipt-window'
import { submissionReceiptIds } from './submission-receipts'
import type { PtySession } from '../types/pty'
import { terminalDelivery } from './terminal-delivery'
import { bindModTerminal } from './mod-terminal-delivery'
import {
  getSessionInputSnapshot,
  isTerminalResponseInput,
  sessionInputPanelOpen,
  writeCoordinatedInput,
} from './session-input-coordinator'
import { ProgramStatusParser, type ProgramStatus } from './program-status'
import { CliSubmissions, type CarriedSubmission, type PrepareSubmission } from './cli-submissions'
import { closeTerminalCommands, refuseTerminalCommand } from './terminal-command-receipts'
import { terminalCommandPromptReady } from './terminal-command-prompt'
import type { CliModTransport } from './cli-mod-transport'
import { bindModEvents } from './cli-mod-events'
import { CliModLink } from './cli-mod-link'
import { CliState } from './cli-state'
import { CliActivity } from './cli-activity'
import { engineTakes, submitToEngine } from './cli-direct-submit'
import { followInputScreen } from './cli-input-screen'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { replayLocalCommands } from './local-command-responses'
import { inputActivity } from './input-activity'
import { controls } from './cli-control-registry'
import { CliDialog } from './cli-dialog'
import { notWaiting } from './submission-cut-in'
import { TurnInterrupt } from './turn-interrupt'
export { sessionCliControl, returnSessionQueue } from './cli-control-registry'
import { returnPreparing } from './submission-expansion'
export { needsTerminalDelivery } from './terminal-delivery-policy'
export class SessionCliControl {
  readonly parser: ProgramStatusParser
  private readonly state: CliState
  private readonly stop: TurnInterrupt
  private readonly activity: CliActivity
  private readonly dialog: CliDialog
  private submissions?: CliSubmissions
  /** Bridge's own queue takes every message with an id (terminal-delivery.ts). */
  private readonly holdQueue: boolean
  private disposeScreen?: () => void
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
    this.state = new CliState(mod, options.inputScreen, () => this.dialog.changed())
    const state = this.state
    this.holdQueue = !mod && !!options.holdQueue
    this.activity = new CliActivity(session, state, { mod: !!mod, queue: this.holdQueue })
    this.dialog = new CliDialog(
      session,
      () => ({ blocked: state.blocked, panel: state.screen?.kind === 'panel' }),
      () => this.submissions?.refreshDialog(),
    )
    this.stop = new TurnInterrupt({
      working: () => state.working() || (!mod && state.blocked),
      turn: () => (state.hasMod ? state.turnId : undefined),
      abort: (turnId, refused) => mod?.abort(turnId, refused) ?? false,
      key: () => {
        this.rawInput('\x03')
        session.onUserInterrupt?.()
        writeCoordinatedInput(session, '\x03')
      },
      changed: () => inputActivity(session),
      keyed: () => refuseTerminalCommand(session, 'compact', 'Compaction was stopped before it finished.'),
    })
    if (options.inputScreen)
      this.disposeScreen = followInputScreen(session, options.inputScreen, {
        painted: (facts) => state.line.screenChanged(facts, () => state.busy()),
        panelChanged: () => this.dialog.changed(),
        ownerChanged: () => this.snapshot(),
        refreshDialog: () => this.submissions?.refreshDialog(),
      })
    const promptWait =
      options.promptWait && ((since: number) => this.stop.note() ?? options.promptWait!(since, state.turnEnded))
    bindSessionInputReadiness(session, options, () => state.osc)

    this.parser = new ProgramStatusParser(
      (status) => this.nativeStatus(status),
      () => session.pty.write('\x1b]7501;?\x1b\\'),
      options.programStatusApp,
    )
    const turns = [() => state.busy(), () => this.stop.request(), () => this.dialog.epoch(), this.stop] as const
    if (this.holdQueue)
      this.submissions = new CliSubmissions(
        session,
        terminalDelivery(session, promptWait, options, {
          blocked: () => state.blocked,
          waiting: (why) => this.submissions?.waiting(why),
        }),
        ...turns,
      )
    if (mod) {
      // A replaced PTY can exit after its successor has taken over the same socket.
      const ownsTerminal = () => session.state === 'running' && !session.isRestarting
      bindModTerminal(session, mod, () => state.blocked)
      bindModReadiness(
        mod,
        () => state.osc,
        () => state.work(),
        this.stop,
      )
      this.link = new CliModLink(session, ownsTerminal)
      this.submissions = new CliSubmissions(session, mod, ...turns)
      bindModEvents(session, mod, {
        state,
        link: this.link,
        submissions: this.submissions,
        ownsTerminal,
        publish: () => this.snapshot(),
        onCapabilitiesChanged,
      })
    }
  }

  /** The CLI is exiting. Keep input blocked without asking the user to answer a dialog. */
  refuseStartup(reason: string): void {
    this.state.refuseStart()
    this.snapshot()
    this.returnQueue(false, reason)
  }

  nativeStatus(status: ProgramStatus): void {
    const { session, state } = this
    if (state.terminalReported(status, () => terminalCommandPromptReady(session, status, () => state.working())))
      this.snapshot()
  }

  /** The chat sent this text to the CLI that runs now. */
  sent(text: string): boolean {
    return !!this.submissions?.sent(text)
  }

  busy(): boolean {
    return this.state.busy()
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
      this.state.screen?.kind !== 'panel' &&
      (this.mod ? this.mod.healthy() : getSessionInputSnapshot(this.session).promptReady)
    )
  }

  pinnedModReady(): boolean {
    return this.state.hasMod
  }

  safeRestartSince(): number | undefined {
    return this.state.safeRestartSince()
  }

  idleBeforeInput(): boolean {
    return this.state.idleBeforeInput()
  }

  pristinePrompt(): boolean {
    return this.state.pristinePrompt()
  }

  /** A line (Enter) was written to the CLI by the user or Bridge in this process. */
  inputSubmitted(): boolean {
    return this.state.line.submitted
  }

  authoritative(): boolean {
    return this.state.authoritative()
  }

  snapshot(): void {
    this.stop.settle()
    this.activity.publish(this.submissions)
  }

  replay(): void {
    this.link?.publish()
    this.snapshot()
    // Reattach publishes the shared receipt registry once, after control state.
    // Queue and terminal lifecycles already write their live outcomes there.
    const localIds = replayLocalCommands(this.session)
    publishReceiptWindow(this.session, [
      ...(this.submissions?.ids() ?? []),
      ...localIds,
      ...submissionReceiptIds(this.session),
    ])
  }

  rawInput(data: string): void {
    // Up can withdraw a native queued item without an addressed receipt. Stop
    // correlating this process rather than attach a later UUID to the wrong ID.
    if (!isTerminalResponseInput(data)) {
      this.dialog.changed()
      this.state.line.typed = true
    }
    if (data.includes('\r') || data.includes('\n')) this.state.line.written(this.state.screen)
    this.submissions?.rawInput(data)
  }

  /** A console dialog or picker owns a console Escape. Otherwise return this session's queue. */
  returnQueue(fromConsole: boolean, warning?: string): string[] {
    if (fromConsole && (this.state.blocked || sessionInputPanelOpen(this.session))) return []
    const returned = this.submissions?.returnQueued(warning) ?? []
    return [...returned, ...returnPreparing(this.session, warning, this.state.startRefused ? 'all' : 'identified')]
  }

  output(): void {
    inputActivity(this.session)
  }

  /** Closes a dialog the CLI opened between turns. A dialog inside a turn (a
   *  permission question) is the turn's, which Stop interrupts as before. */
  closeIdleDialog(): boolean {
    return !this.state.working() && (!!this.mod || !this.state.blocked) && this.dialog.close()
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
    this.state.line.written(this.state.screen)
    // Commands, mentions and attachments too: the queue types them at the
    // CLI's prompt in the user's order, never into the CLI's own queue.
    if (submissionId && (this.holdQueue || this.mod))
      return this.submissions!.submit(submissionId, text, userText, prepare)
    if (!engineTakes(this.session, userText, submissionId)) return false
    if (submissionId) return this.submissions?.submit(submissionId, text, userText, prepare) ?? false
    // Older clients retain native mid-turn semantics, including their queue mirror.
    if (this.busy()) return false
    return submitToEngine(this.session, this.mod, text, prepare)
  }

  replaySubmission(id: string): boolean {
    return this.submissions?.replayId(id) ?? false
  }

  /** Ends what the CLI does (turn-interrupt.ts) or stops the message on its way (submission-stop.ts).
   *  False: nothing to interrupt. */
  interrupt(): boolean {
    return (this.state.turnId === null && !!this.submissions?.halt.request()) || this.stop.request()
  }

  /** A message is between Bridge's queue and its turn. */
  readonly delivering = () => !!this.submissions?.halt.going

  /** Another press for work that has just ended: the key would reach the idle
   *  prompt, and an abort the turn of the message that was next. */
  justInterrupted(): boolean {
    return this.stop.justEnded()
  }
}
