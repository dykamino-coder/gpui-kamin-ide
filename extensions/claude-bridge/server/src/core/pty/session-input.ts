// The one way into a session's CLI. Messages, typed keys, a driver's preparation
// and Bridge's own commands share one prompt, and only one of them writes at a
// time: messages wait in a queue, keys are held until the text before them is
// through, maintenance takes the prompt only when nobody else wants it.
import type { PtySession } from '../types/pty'
import { ComposerView } from './composer-view'
import { HeldKeys } from './held-keys'
import { InputMaintenance, type PromptUse } from './input-maintenance'
import { InputTransaction, preparedSubmission, type InputSubmission } from './input-transaction'
import { signalPrompt } from './prompt-wait'
import { deferUntilConfigured } from './session-configuration-gate'
import { holdConfiguredInput } from './session-configured-input'
import { PreparationRun, PreparationSlot, type Preparation } from './session-preparation'
import type { InputSurface } from './terminal-input-screen'

export class SessionInput {
  promptReady = false
  /** The CLI has shown a prompt: before that it can lose the paste markers. */
  private promptObserved = false
  readonly composer: ComposerView
  private readonly queue: InputSubmission[] = []
  private readonly heldKeys: HeldKeys
  private active: InputTransaction | PreparationRun | null = null
  private readonly preparation: PreparationSlot
  readonly maintenance: InputMaintenance

  constructor(private readonly session: PtySession) {
    this.heldKeys = new HeldKeys(session)
    this.composer = new ComposerView(session, {
      writing: () => !!this.active,
      draftGone: () => this.maintenance.schedule('raw-input-cleared'),
    })
    this.preparation = new PreparationSlot(session, {
      // Bridge's own commands can be in the queue too: they are no input to run for.
      messages: () => this.queue.filter((queued) => !queued.maintenance).map((queued) => queued.text),
      keysHeld: () => !this.heldKeys.empty,
      finished: (outcome) => {
        this.active = null
        if (outcome === 'drop') this.dropHeld()
        this.proceed()
      },
      again: () => {
        this.active = null
        if (this.promptReady) this.prepareNow()
      },
    })
    this.maintenance = new InputMaintenance(session, {
      promptUse: () => this.promptUse(),
      free: () => !this.promptUse() && !this.preparation.pending,
      lastKeyAt: () => this.composer.lastKeyAt,
      start: (job) => this.begin({ text: job.text, maintenance: job }),
    })
  }

  snapshot() {
    const { active } = this
    const kind = active instanceof PreparationRun ? 'preparation' : active?.maintenance ? 'maintenance' : 'user'
    return {
      promptReady: this.promptReady,
      promptObserved: this.promptObserved,
      rawInputDirty: this.composer.draft,
      activeKind: active && kind,
      queuedSubmissions: this.queue.length,
      pendingMaintenance: this.maintenance.keys,
    }
  }

  // ─── The CLI's prompt ───

  show(surface: InputSurface): void {
    this.composer.show(surface)
    if (this.composer.occupied) this.setPromptReady(false)
    this.composer.settleDraft()
  }

  /** What the screen shows wins over a hook that says the CLI is idle. */
  setPromptReady(ready: boolean): void {
    this.promptReady = ready && !this.composer.occupied
    if (this.promptReady) {
      this.promptObserved = true
      if (!this.active && this.preparation.pending) this.prepareNow()
      else this.startNext()
      signalPrompt(this.session)
    }
    this.maintenance.schedule('prompt-ready')
  }

  // ─── Messages ───

  submit(submission: InputSubmission): void {
    this.maintenance.stop()
    if (this.promptObserved && !this.active && !this.preparation.pending && !this.waitsForConfiguration())
      return this.begin(submission)
    this.queue.push(submission)
    // A preparation cancelled earlier runs again before this message.
    if (this.promptReady && !this.active) this.prepareNow()
  }

  /** Takes a message back whose Enter was not pressed. */
  withdraw(submission: InputSubmission): boolean {
    if (this.active instanceof InputTransaction && this.active.withdraw(submission)) return true
    const at = this.queue.indexOf(submission)
    return at >= 0 && !!this.queue.splice(at, 1)
  }

  // ─── Typed keys ───

  /** Why keys would be refused now, before anything sees them: only held keys take budget. */
  refusal(data: string): string | undefined {
    const configured = holdConfiguredInput(this.session, data, this.composer.panelOpen)
    if (configured) return configured.refusal
    return this.holdsKeys && !data.includes('\x03') ? this.heldKeys.refusal(data) : undefined
  }

  /** Returns the reason when the keys are refused. */
  type(data: string): string | undefined {
    if (this.session.state !== 'running') return undefined
    const configured = holdConfiguredInput(this.session, data, this.composer.panelOpen, (key) => this.type(key))
    if (configured) return configured.refusal
    if (data.includes('\x03')) {
      if (!this.interrupt()) this.writeKeys(data)
      return undefined
    }
    if (!this.holdsKeys) {
      this.writeKeys(data)
      return undefined
    }
    const refused = this.heldKeys.hold(data)
    if (refused) return refused
    // Keys are input too: a cancelled preparation runs again before them, so a
    // message typed into the console finds the driver's work done.
    if (!this.active && this.promptReady) this.prepareNow()
    return undefined
  }

  // ─── A driver's preparation ───

  prepare(preparation: Preparation): void {
    this.preparation.set(preparation)
    if (this.promptReady && !this.active) this.prepareNow()
  }

  /** A newer listener replaces the old one; teardown discards it. */
  afterPreparation(ready: () => void): void {
    if (this.active instanceof PreparationRun) this.active.onPrepared = ready
  }

  /** The session is over: every sender is told, nothing more is written. */
  clear(): void {
    const { active } = this
    this.active = null
    this.preparation.set(null)
    this.composer.surface = undefined
    if (active instanceof PreparationRun) active.end()
    this.maintenance.clear()
    if (active instanceof InputTransaction) active.abandon()
    this.dropHeld()
  }

  private get holdsKeys(): boolean {
    return !!this.active || this.preparation.holdsKeys
  }

  private promptUse(): PromptUse | undefined {
    if (this.session.state !== 'running') return 'not-running'
    if (this.session.detachedAt) return 'detached'
    if (!this.promptReady) return 'prompt-not-ready'
    if (this.composer.draft) return 'raw-input'
    if (this.active) return 'submission-active'
    return this.queue.length ? 'user-queue' : undefined
  }

  private waitsForConfiguration(): boolean {
    return deferUntilConfigured(this.session, this, () => this.setPromptReady(this.promptReady))
  }

  private startNext(): void {
    if (this.active || this.session.state !== 'running') return
    const next = this.queue.shift()
    if (next) this.begin(next)
  }

  private begin(submission: InputSubmission): void {
    if (this.session.state !== 'running') return submission.written?.(false)
    if (this.composer.panelOpen || this.waitsForConfiguration()) {
      this.queue.unshift(submission)
      return
    }
    this.maintenance.stop()
    const ready = preparedSubmission(submission)
    if (!ready) {
      submission.written?.(false)
      return this.proceed()
    }
    const transaction = new InputTransaction(this.session, ready, {
      surface: () => this.composer.surface,
      entered: ({ maintenance }) => {
        this.promptReady = false
        if (maintenance) this.maintenance.entered(maintenance)
      },
      finished: (finished, submitted) => {
        this.active = null
        if (!submitted && finished.maintenance) this.maintenance.holdOff()
        finished.report(submitted)
        this.proceed()
      },
    })
    this.active = transaction
    this.composer.takeOver()
    if (ready.maintenance) this.maintenance.started(ready.maintenance)
    transaction.start()
  }

  /** The prompt is free again: first the keys typed meanwhile, then the next message. */
  private proceed(): void {
    this.heldKeys.flush((data) => this.type(data))
    this.startNext()
    if (!this.active) this.maintenance.schedule('queue-drained')
  }

  /** Ctrl+C drops what is held. True: a preparation keeps the key until it has put the prompt back. */
  private interrupt(): boolean {
    this.dropHeld()
    const { active } = this
    if (active instanceof PreparationRun && active.interrupt()) return true
    if (active instanceof InputTransaction) active.abandon()
    else active?.cancel()
    this.active = null
    return false
  }

  private writeKeys(data: string): void {
    this.maintenance.stop()
    this.session.pty.write(data)
    if (this.composer.typed(data)) this.promptReady = false
    this.maintenance.schedule('raw-input-cleared')
  }

  private prepareNow(): void {
    this.preparation.start((run) => {
      this.maintenance.stop()
      this.active = run
    })
  }
  /** Tells each sender that its message was not sent. */
  private dropHeld(): void {
    this.heldKeys.take()
    for (const queued of this.queue.splice(0)) queued.written?.(false)
  }
}
