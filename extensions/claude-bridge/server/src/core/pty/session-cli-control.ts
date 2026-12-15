import { submissionReceiptIds } from './submission-receipts'
// Main-turn lifecycle and terminal status share one precedence decision.
import type { PtySession } from '../types/pty'
import { sendToClient, writeInputToSession } from './session-io'
import { terminalDelivery } from './terminal-delivery'
import {
  getSessionInputSnapshot,
  setSessionInputGuard,
  sessionInputAllowed,
  isTerminalResponseInput,
  reconcileSessionInputSurface,
  sessionInputPanelOpen,
  setSessionPromptReady,
  submitCoordinatedText,
} from './session-input-coordinator'
import { ProgramStatusParser, type ProgramStatus } from './program-status'
import { CliSubmissions, type CarriedSubmission, type PrepareSubmission } from './cli-submissions'
import { terminalCommandPromptReady } from './terminal-command-receipts'
import { CLI_MOD_VERSION, type CliModTransport } from './cli-mod-transport'
import type { JsonlEntry } from '../../shared/jsonl-types'
import type { TerminalInputScreen } from './terminal-input-screen'
import { randomUUID } from 'node:crypto'
import { replayLocalCommands } from './local-command-responses'

const controls = new WeakMap<PtySession, SessionCliControl>()

/** Text only the CLI's own input line understands: a slash command, an
 *  @-mention, a pasted image or an attachment path line, which the CLI expands.
 *  Such a message goes through the terminal on purpose, not as a fallback. */
export function needsTerminalDelivery(text: string): boolean {
  return (
    /^\s*\//.test(text) ||
    /(^|\s)@\S/.test(text) ||
    /\[Image(?:\s|#|\])/.test(text) ||
    /(?:^|\n)(?:\/|[A-Za-z]:[\\/])\S/.test(text)
  )
}
export class SessionCliControl {
  readonly parser: ProgramStatusParser
  private osc: ProgramStatus | undefined
  private oscWorkingTurnId: string | null = null
  private oscDoneTurnId: string | null = null
  private turnId: string | null = null
  private modReady = false
  private lastPromptSubmission = 0
  /** When the line that started the latest turn was written (0: none in this
   *  process). A line the CLI answered without a turn (a local command such as
   *  /mcp) leaves it as it was: there is no reply of its to wait for. */
  private turnSubmission = 0
  private awaitingPrompt = false
  /** The input screen's panel counters when the last line was written. */
  private screenAtSubmission = { panel: 0, returned: 0 }
  /** The CLI reported a dialog of its own after the last line was written. */
  private dialogAfterLine = false
  private receivedUserInput = false
  private readonly dialogSession = randomUUID()
  private dialogRevision = 0
  private submissions?: CliSubmissions
  /** Bridge's own queue takes every message with an id (terminal-delivery.ts). */
  private readonly holdQueue: boolean
  private disposeScreen?: () => void
  private inputScreen?: TerminalInputScreen

  constructor(
    private readonly session: PtySession,
    private readonly mod?: CliModTransport,
    onCapabilitiesChanged?: () => void,
    /** For a CLI with nativeStatus but no mod, Bridge queues every message (terminal-delivery.ts).
     *  `promptWait(since, turnEnded)` explains why the prompt cannot take input
     *  or has not returned since Bridge's last hand-off. `turnEnded` permits
     *  stale-screen recovery, never input without a prompt. */
    options: {
      holdQueue?: boolean
      promptWait?: (since: number, turnEnded: boolean) => string | undefined
      steering?: { key: string; wait: () => string | undefined }
      inputScreen?: TerminalInputScreen
      programStatusApp?: string
    } = {},
  ) {
    controls.set(session, this)
    this.inputScreen = options.inputScreen
    if (this.inputScreen) {
      let previous = this.inputScreen.current.kind
      session.arrowsNavigate = () => this.inputScreen!.current.kind === 'panel'
      this.disposeScreen = this.inputScreen.subscribe((facts) => {
        reconcileSessionInputSurface(session, facts)
        // Screen repaint is not another lifecycle event. Publish only an
        // ownership transition; first paint is not a native turn boundary.
        const changed = previous !== facts.kind
        const owned = previous === 'panel' || previous === 'busy' || facts.kind === 'panel' || facts.kind === 'busy'
        const panel = previous === 'panel' || facts.kind === 'panel'
        previous = facts.kind
        // The line opened a panel of the CLI's own (a local command) and the
        // empty prompt is back without a turn: the CLI is no longer busy with it.
        if (
          this.awaitingPrompt &&
          facts.kind === 'composer' &&
          facts.draft === '' &&
          facts.panel > this.screenAtSubmission.panel &&
          facts.returned > this.screenAtSubmission.returned &&
          !this.busy()
        )
          this.awaitingPrompt = false
        if (changed && panel) this.dialogRevision++
        if (changed && owned) this.snapshot()
        // A panel the CLI shows only on its screen holds the queue like a
        // reported dialog: the waiting question gets (or loses) its close action.
        if (changed && panel) this.submissions?.refreshDialog()
      })
    }
    const promptWait =
      options.promptWait && ((since: number) => options.promptWait!(since, this.osc === 'done' || this.osc === 'error'))
    setSessionInputGuard(session, ({ ownsComposer }) => this.osc !== 'blocked' && (ownsComposer || !promptWait?.(0)))

    this.parser = new ProgramStatusParser(
      (state) => this.onProgramStatus(state),
      () => session.pty.write('\x1b]7501;?\x1b\\'),
      options.programStatusApp,
    )
    this.holdQueue = !mod && !!options.holdQueue
    if (this.holdQueue)
      this.submissions = new CliSubmissions(
        session,
        terminalDelivery(
          session,
          promptWait,
          options.steering && {
            ...options.steering,
            wait: () =>
              this.osc === 'blocked'
                ? 'Waiting for the CLI permission dialog before sending the immediate clarification.'
                : options.steering!.wait(),
          },
        ),
        () => this.busy(),
        // "Interrupt and send" on a queued message: Stop the turn; it goes once it ended.
        () => {
          if (!this.busy()) return false
          session.onUserInterrupt?.()
          return writeInputToSession(session, '\x03')
        },
        () => this.dialogEpoch(),
      )
    if (mod) {
      // A replaced PTY can exit after its successor has taken over the same socket.
      const ownsTerminal = () => session.state === 'running' && !session.isRestarting
      mod.terminalDelivery = {
        needs: needsTerminalDelivery,
        send: (text, done) => {
          // The arm response carries a newer input snapshot than dispatch did.
          // Nothing reached the PTY yet: this is waiting, not a failed delivery.
          if (this.osc === 'blocked') {
            done('waiting')
            return
          }
          const input = getSessionInputSnapshot(session)
          if (input.rawInputDirty || input.activeKind || input.queuedSubmissions) {
            done(false)
            return
          }
          submitCoordinatedText(
            session,
            text,
            (sent) => {
              done(!sent && !sessionInputAllowed(session) ? 'waiting' : sent)
            },
            undefined,
            () => this.osc !== 'blocked',
          )
        },
      }
      mod.promptWait = () =>
        this.osc === 'blocked'
          ? 'CLI is waiting for your action. Open the terminal to continue.'
          : this.busy()
            ? 'Waiting for the CLI to finish its current turn.'
            : undefined
      mod.onInputState = (state) => {
        if (!ownsTerminal()) return
        const next = state === 'dialog' ? 'blocked' : state === 'turn' ? 'working' : 'idle'
        if (state === 'turn') this.turnStarted()
        if (this.osc !== next) this.dialogRevision++
        this.osc = next
        // The CLI's own word on a line that opened its dialog (a local command
        // such as /mcp, whatever its screen looks like): its composer takes
        // input again and no turn began, so the CLI is back from that line.
        if (state === 'dialog' && this.awaitingPrompt) this.dialogAfterLine = true
        if (state === 'ready' && this.awaitingPrompt && this.dialogAfterLine && !this.lineStartedTurn() && !this.busy())
          this.awaitingPrompt = false
        this.submissions?.waiting(state === 'ready' ? undefined : mod.promptWait?.(0))
        this.snapshot()
      }
      const timeout = setTimeout(() => {
        if (ownsTerminal() && !mod.healthy()) this.warnFallback()
      }, 15_000)
      timeout.unref()
      this.submissions = new CliSubmissions(
        session,
        mod,
        () => this.busy(),
        () => this.interrupt(),
        () => this.dialogEpoch(),
      )
      mod.onTurn = (turnId) => {
        if (!ownsTerminal()) return
        const changed = turnId !== this.turnId
        const becameReady = !this.modReady
        this.modReady = true
        this.turnId = turnId
        if (becameReady) onCapabilitiesChanged?.()
        if (changed && turnId !== null) this.turnStarted()
        if (changed || becameReady) {
          if (this.osc === 'working' && this.oscWorkingTurnId === null) this.oscWorkingTurnId = turnId
          // A terminal blocked report from the previous turn cannot survive a boundary.
          if (changed && this.osc === 'blocked') {
            this.dialogRevision++
            this.osc = undefined
          }
          this.snapshot()
        }
      }
      mod.onUnavailable = () => {
        if (!ownsTerminal()) return
        this.modReady = false
        onCapabilitiesChanged?.()
        this.turnId = null
        this.oscWorkingTurnId = null
        this.oscDoneTurnId = null
        this.submissions?.uncertain()
        this.snapshot()
        this.warnFallback()
      }
      mod.onUncertain = (submissionId) => {
        if (!ownsTerminal()) return
        this.submissions?.uncertain(submissionId)
        sendToClient(session.ws, {
          type: 'session:output',
          sessionId: session.id,
          data: '\r\n[Bridge: mod delivery unconfirmed; check the transcript before resending.]\r\n',
        })
      }
    }
  }

  private warnFallback(): void {
    sendToClient(this.session.ws, {
      type: 'session:output',
      sessionId: this.session.id,
      data: `\r\n[Bridge: CLI mod unavailable or incompatible (requires ${CLI_MOD_VERSION}); chat delivery waits for reconnection. Check the terminal.]\r\n`,
    })
  }

  /** Авторитетное состояние из хуков/строки состояния родного CLI. */
  nativeStatus(state: ProgramStatus): void {
    this.onProgramStatus(state)
  }

  private onProgramStatus(state: ProgramStatus): void {
    if (state !== this.osc) this.dialogRevision++
    if (state === 'idle' || state === 'done') terminalCommandPromptReady(this.session)
    const ended = state === 'done' || state === 'error'
    // Pair either main PTY turn ending with the mod turn that was active
    // when it started. A delayed ending cannot release a newer mod turn.
    if (state === 'working') this.turnStarted()
    if (state === 'working' && this.oscWorkingTurnId === null) {
      this.oscWorkingTurnId = this.turnId
      this.oscDoneTurnId = null
    } else if (ended && this.oscWorkingTurnId !== null) {
      this.oscDoneTurnId = this.oscWorkingTurnId
      this.oscWorkingTurnId = null
    } else if (state === 'idle' || state === 'clear') {
      this.oscWorkingTurnId = null
      if (state === 'clear') this.oscDoneTurnId = null
    }
    if (state === 'idle' || ended) this.awaitingPrompt = false
    this.osc = state === 'clear' ? undefined : state
    this.snapshot()
  }

  private modTurnWorking(): boolean {
    return this.turnId !== null && this.turnId !== this.oscDoneTurnId
  }

  private busy(): boolean {
    // OSC is synchronous with PTY output; the mod heartbeat can arrive later.
    return (
      this.inputScreen?.current.kind === 'panel' ||
      this.modTurnWorking() ||
      this.osc === 'working' ||
      this.osc === 'blocked'
    )
  }

  /** Why this CLI must keep running, or null when it sits idle at its prompt.
   *  Without the mod or OSC status (before the first turn, older CLIs) the
   *  hook-driven prompt state decides; no known prompt counts as work. */
  liveWork(): 'turn' | 'submission' | 'status-unknown' | null {
    if (this.authoritative()) {
      if (this.busy()) return 'turn'
    } else if (!getSessionInputSnapshot(this.session).promptReady) return 'status-unknown'
    if (this.submissions?.pending()) return 'submission'
    return null
  }

  /** Typed input can be delivered as intended: through the mod when this CLI
   *  has one (otherwise it would fall back to terminal typing with a warning),
   *  or at a visible prompt without it. */
  inputReady(): boolean {
    return (
      this.inputScreen?.current.kind !== 'panel' &&
      (this.mod ? this.mod.healthy() : getSessionInputSnapshot(this.session).promptReady)
    )
  }

  pinnedModReady(): boolean {
    return !!this.mod?.healthy() && this.modReady
  }

  /** A terminal-level idle signal after our last send, independent of the mod
   *  heartbeat: when the line that started the latest turn was written, whose
   *  reply a restart must find saved (0: no turn in this process, the saved
   *  transcript's last turn decides). */
  safeRestartSince(): number | undefined {
    if (this.awaitingPrompt || this.busy() || (this.osc !== 'idle' && this.osc !== 'done')) return undefined
    return this.turnSubmission
  }

  private turnStarted(): void {
    this.turnSubmission = this.lastPromptSubmission
  }

  /** A turn began since the last line was written. */
  private lineStartedTurn(): boolean {
    return this.lastPromptSubmission > 0 && this.turnSubmission === this.lastPromptSubmission
  }

  /** A driver-owned startup panel can cover the prompt while the CLI is
   * explicitly idle. Never infer this from a missing status or an empty queue. */
  idleBeforeInput(): boolean {
    return this.osc === 'idle' && !this.receivedUserInput && !this.modTurnWorking()
  }

  pristinePrompt(): boolean {
    return !this.receivedUserInput && !this.busy() && this.osc !== 'error'
  }

  /** A line (Enter) was written to the CLI by the user or Bridge in this process. */
  inputSubmitted(): boolean {
    return this.lastPromptSubmission > 0
  }

  private markSubmission(): void {
    this.receivedUserInput = true
    this.lastPromptSubmission = Date.now()
    this.awaitingPrompt = true
    this.dialogAfterLine = false
    const facts = this.inputScreen?.current
    this.screenAtSubmission = { panel: facts?.panel ?? 0, returned: facts?.returned ?? 0 }
  }

  authoritative(): boolean {
    return !!(this.mod?.healthy() && this.modReady) || this.osc !== undefined
  }

  snapshot(): void {
    const hasMod = !!this.mod?.healthy() && this.modReady
    const receipts = this.mod ? hasMod : !!this.submissions
    sendToClient(this.session.ws, {
      type: 'session:submission',
      sessionId: this.session.id,
      id: '',
      capable: receipts && (this.submissions?.capable ?? true),
    })
    if (!hasMod && this.osc === undefined) return
    const waiting = this.osc === 'blocked'
    const isWorking = hasMod ? this.modTurnWorking() : this.osc === 'working' || waiting
    const surface = this.inputScreen?.current.kind
    const promptReady = !isWorking && !waiting && surface !== 'panel' && surface !== 'busy'
    setSessionPromptReady(this.session, promptReady)
    sendToClient(this.session.ws, {
      type: 'session:activity',
      sessionId: this.session.id,
      hookDriven: true,
      isWorking,
      waiting,
      // The chat queue accepts the first message while the terminal guard still waits for a composer.
      promptReady: promptReady || (this.holdQueue && surface === 'busy' && this.pristinePrompt()),
      rawTitle: '',
      cliMod: hasMod,
    })
  }

  replay(): void {
    this.snapshot()
    // Reattach publishes the shared receipt registry once, after control state.
    // Queue and terminal lifecycles already write their live outcomes there.
    const localIds = replayLocalCommands(this.session)
    // After a server or CLI restart the client may still show receipts this
    // process never saw; list what is tracked so it can stop waiting for them.
    sendToClient(this.session.ws, {
      type: 'session:submission',
      sessionId: this.session.id,
      id: '',
      known: [...new Set([...(this.submissions?.ids() ?? []), ...localIds, ...submissionReceiptIds(this.session)])],
    })
  }

  rawInput(data: string): void {
    // Up can withdraw a native queued item without an addressed receipt. Stop
    // correlating this process rather than attach a later UUID to the wrong ID.
    if (!isTerminalResponseInput(data)) {
      this.dialogRevision++
      this.receivedUserInput = true
    }
    if (data.includes('\r') || data.includes('\n')) this.markSubmission()
    this.submissions?.rawInput(data)
  }

  /** Escape addressed to this session, from the chat or from its console. A
   *  dialog or picker open in the console owns a console Escape. */
  returnQueue(fromConsole: boolean, warning?: string): string[] {
    if (fromConsole && (this.osc === 'blocked' || sessionInputPanelOpen(this.session))) return []
    return this.submissions?.returnQueued(warning) ?? []
  }

  /** A redraw is not a new dialog. State transitions and user input above
   * invalidate buttons; the CLI does not expose an invisible dialog identity. */
  output(): void {}

  /** A dialog the CLI reported (OSC blocked) or a panel its screen shows while
   *  nothing of Bridge's is typing: a menu its own paste opened (completion of
   *  a command) or its own preparation's panel is not the user's to close. */
  private dialogEpoch(): string | undefined {
    const panel = this.inputScreen?.current.kind === 'panel' && !getSessionInputSnapshot(this.session).activeKind
    return this.osc === 'blocked' || panel ? `${this.dialogSession}:${this.dialogRevision}` : undefined
  }

  /** Stop or Escape from the chat while no turn runs: what holds the chat is a
   *  dialog the CLI opened between turns (a command's own screen, such as
   *  /mcp), and Escape closes it as it does from the console. Ctrl+C there
   *  left the dialog open and the chat busy. A dialog inside a turn (a
   *  permission question) is the turn's, which Stop interrupts as before. */
  closeIdleDialog(): boolean {
    const turn = this.modTurnWorking() || this.osc === 'working' || (!this.mod && this.osc === 'blocked')
    const input = getSessionInputSnapshot(this.session)
    if (turn || this.dialogEpoch() === undefined || input.activeKind || input.queuedSubmissions) return false
    if (!writeInputToSession(this.session, '\x1b')) return false
    this.submissions?.refreshDialog()
    return true
  }

  action(id: string, action: string, epoch?: string, origin = this.session.ws): void {
    if (action === 'close-dialog') {
      const input = getSessionInputSnapshot(this.session)
      // No await between compare and write. The first click consumes the epoch,
      // including a second client clicking the same rendered button.
      const allowed =
        typeof epoch === 'string' &&
        epoch === this.dialogEpoch() &&
        this.submissions?.pendingId(id) &&
        !input.activeKind &&
        !input.queuedSubmissions
      if (allowed) {
        writeInputToSession(this.session, '\x1b')
      }
      if (allowed) this.submissions?.refreshDialog()
      else
        sendToClient(origin, {
          type: 'session:submission',
          sessionId: this.session.id,
          id,
          actionRejected: true,
          dialogEpoch: this.dialogEpoch(),
          warning: 'The dialog changed. Check the terminal and use the updated action.',
        })
      return
    }
    this.submissions?.action(id, action)
  }

  /** Newly appended transcript records of this session's CLI. */
  transcript(entries: readonly JsonlEntry[]): void {
    this.submissions?.transcript(entries)
  }

  handoff(): string[] {
    return this.submissions?.handoff() ?? []
  }

  /** Engine switch: see CliSubmissions.retire. */
  retire(): { moved: CarriedSubmission[]; returned: CarriedSubmission[] } {
    return this.submissions?.retire() ?? { moved: [], returned: [] }
  }

  close(): void {
    this.disposeScreen?.()
    this.submissions?.close()
    controls.delete(this.session)
  }

  /** `text` goes to the CLI; `userText` is what the user wrote (receipts,
   *  routing): a hidden history block may quote a command or a mention. */
  submit(text: string, submissionId?: string, userText = text, prepare?: PrepareSubmission): boolean {
    this.markSubmission()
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

  interrupt(): boolean {
    if (!this.turnId || !this.modTurnWorking()) return false
    return this.mod?.abort(this.turnId, () => this.session.pty.write('\x03')) ?? false
  }
}

export function sessionCliControl(session: PtySession): SessionCliControl | undefined {
  return controls.get(session)
}

/** Escape for a session: see SessionCliControl.returnQueue; a ChatGPT chat
 *  returns the messages that wait for its turn's end (codex-held-submissions.ts). */
export function returnSessionQueue(session: PtySession | undefined, fromConsole: boolean): string[] {
  if (!session) return []
  const control = sessionCliControl(session)
  return (control ? control.returnQueue(fromConsole) : session.agentInput?.returnQueue?.()) ?? []
}
