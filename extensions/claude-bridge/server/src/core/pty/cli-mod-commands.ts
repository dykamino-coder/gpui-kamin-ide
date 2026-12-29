// What the server asks of the module in the CLI, from its request to the module's
// answer: prompts, the arm before a text is typed, the end of a turn.
import { TERMINAL_COMMAND } from '../../shared/terminal-command'
import {
  promptCommand,
  settleAcks,
  typing,
  type Command,
  type ComposerQuestion,
  type Pending,
  type Take,
  type TerminalDelivery,
  type TypedEnds,
} from './cli-mod-command'
import { typedText } from './typed-text'

export abstract class CliModCommands {
  readonly storesPrompts = true
  readonly steersQueue = true
  get holdsWhileBusy(): boolean {
    return !!this.terminalDelivery
  }
  protected readonly pending = new Map<number, Pending>()
  private sequence = 0
  private unsent: { unsent?: string; untyped?: true } = {}
  terminalDelivery?: TerminalDelivery
  private readonly shown = new Map<string, () => void>()
  /** The message whose text went to the composer, not yet its Enter. */
  private pasted?: string
  /** The CLI never read this message, whoever stopped it. */
  onReturned: (submissionId: string) => void = () => {}
  /** A prompt with a note of Bridge's stands in the composer: where the note is (returned-note.ts). */
  onNote: (text: string, again: boolean) => [number, number][] = () => []
  /** `rejected`: the CLI's own answer; otherwise nothing more is known of the message. */
  onUncertain: (submissionId?: string, rejected?: true) => void = () => {}
  private parts: Take[] = []
  private onEmpty?: () => void
  /** The message goes through the composer, in this form. */
  onTyped: (submissionId: string, text: string) => void = () => {}
  promptWait?: (since: number) => string | undefined
  steerWait?: () => string | undefined
  abstract healthy(): boolean
  /** Something waits for the module. */
  protected abstract wake(): void

  /** Calls back once, when the CLI's composer holds no text (composer-view.ts). */
  whenEmpty(then: () => void): void {
    this.onEmpty = then
    this.wake()
  }

  /** What a request says of that question; true while the module looks. */
  protected composerReport(state: unknown): boolean {
    const then = state === 'empty' ? this.onEmpty : undefined
    if (then) this.onEmpty = undefined
    then?.()
    return state === 'watched'
  }

  protected takeCommands(watched = false): (Command | Take | ComposerQuestion)[] {
    const commands: (Command | Take | ComposerQuestion)[] = this.parts.splice(0)
    if (this.onEmpty && !watched) commands.push({ id: 0, kind: 'composer' })
    for (const pending of this.pending.values()) {
      // Same-instance recovery repeats IDs, not deliveries: the module keeps
      // pending jobs and completed receipts. Arms can also repair a lost poll.
      if (!pending.claimed || pending.replay || pending.command.kind === 'arm') {
        pending.progressAt ??= Date.now()
        pending.claimed = true
        pending.replay = false
        commands.push(pending.command)
      }
    }
    return commands
  }

  /** What the module reports of texts and commands. */
  protected settle({ acks, notes }: Record<string, unknown>): void {
    for (const { text, again } of Array.isArray(notes) ? notes.slice(0, 8) : []) {
      const parts = typeof text === 'string' ? this.onNote(text, again === true) : []
      if (parts.length) this.parts.push({ id: 0, kind: 'take', text, parts })
    }
    if (this.parts.length) this.wake()
    settleAcks(
      this.pending,
      acks,
      (id) => this.onUncertain(id, true),
      (id) => this.onReturned(id),
      this.stood,
    )
  }

  progressAt(submissionId: string): number | undefined {
    for (const pending of this.pending.values())
      if (pending.command.kind !== 'abort' && pending.command.submissionId === submissionId) return pending.progressAt
    return undefined
  }

  submit(
    text: string,
    fallback: () => void,
    submissionId?: string,
    accepted?: () => void,
    dropped?: (why?: string) => void,
    userText = text,
    deferred?: () => void,
  ): boolean {
    if (!this.healthy() || this.pending.size >= 64 || Buffer.byteLength(text) > 131_072) return false
    const ends = { accepted, dropped, deferred }
    const typed = (stopped = false) => this.type(submissionId!, text, ends, fallback, stopped)
    if (submissionId && this.terminalDelivery?.needs(userText)) return typed()
    const stopped = submissionId && this.terminalDelivery ? () => void (typed(true) || dropped?.()) : fallback
    const plugin = () => this.enqueuePrompt('submit', text, fallback, accepted, submissionId, stopped, dropped)
    if (!submissionId || !this.terminalDelivery) return plugin()
    return this.fill(submissionId, text, ends, fallback, () => void (plugin() || dropped?.()))
  }

  steer(
    text: string,
    accepted: () => void,
    dropped: (why?: string) => void,
    submissionId?: string,
    deferred?: () => void,
  ) {
    const ends = { accepted, dropped, deferred }
    if (submissionId && this.terminalDelivery && TERMINAL_COMMAND.test(text))
      return this.type(submissionId, text, ends, dropped, false, true)
    // The turn it was meant for was stopped meanwhile: it is the next message then.
    const typed = () => this.type(submissionId!, text, ends, dropped, true) || dropped()
    const stopped = submissionId && this.terminalDelivery ? () => void typed() : undefined
    return this.enqueuePrompt('steer', text, dropped, accepted, submissionId, stopped, dropped)
  }

  private type(id: string, sent: string, ends: TypedEnds, fallback: () => void, stopped: boolean, duringTurn?: true) {
    const text = typedText(sent)
    this.onTyped(id, text)
    const enter = typing(this.terminalDelivery!, text, ends, this.entered(id), this.shows(id), stopped)
    return this.arm(id, enter, fallback, text, duringTurn)
  }

  /** The CLI tells the model what a session has (its environment, skills, agents, tools) only with a prompt
   *  the person entered. So the module puts the text into the composer, the terminal presses Enter, and
   *  the module gives the CLI the exact text on its way out. `draft`: the person's own text is there. */
  private fill(id: string, sent: string, ends: TypedEnds, fallback: () => void, draft: () => void): boolean {
    const exact = sent.toWellFormed() // as the CLI stores it
    if (exact !== sent) this.onTyped(id, exact)
    const shown = (seen: () => void) => {
      const forget = this.shows(id)(seen)
      const command: Command = { id: ++this.sequence, kind: 'fill', submissionId: id }
      this.enqueue({ command, claimed: false, fallback: () => {} })
      return () => {
        forget()
        if (!this.pending.get(command.id)?.claimed) this.pending.delete(command.id)
      }
    }
    const text = typedText(exact)
    const enter = typing(this.terminalDelivery!, text, ends, this.entered(id), shown, false, true)
    return this.arm(id, enter, fallback, text, undefined, { exact, draft })
  }

  private enqueuePrompt(
    kind: 'submit' | 'steer',
    text: string,
    fallback: () => void,
    accepted?: () => void,
    submissionId?: string,
    stopped?: () => void,
    dropped?: () => void,
  ): boolean {
    if (!this.healthy() || this.pending.size >= 64 || Buffer.byteLength(text) > 131_072) return false
    const command = promptCommand(++this.sequence, kind, text, fallback, accepted, submissionId)
    return this.enqueue({ ...command, stopped, dropped })
  }

  private entered = (submissionId: string) => (sent: boolean | 'waiting') => {
    const untyped = sent === 'waiting' && this.pasted !== submissionId
    this.pasted = undefined
    this.unsent = sent === true ? {} : { unsent: submissionId, ...(untyped ? { untyped } : {}) }
  }

  /** Told by the module when the typed message stands in the composer. */
  readonly shows = (submissionId: string) => (seen: () => void) => {
    this.pasted = submissionId
    this.shown.set(submissionId, seen)
    return () => void this.shown.delete(submissionId)
  }

  protected stood = (submissionId: string): void => this.shown.get(submissionId)?.()

  private enqueue(pending: Pending): true {
    this.pending.set(pending.command.id, pending)
    this.wake()
    return true
  }

  arm(
    submissionId: string,
    accepted: () => void,
    fallback: () => void,
    text?: string,
    duringTurn?: true,
    { exact, draft }: { exact?: string; draft?: () => void } = {},
  ): boolean {
    if (!this.healthy() || this.pending.size >= 64) return false
    const command: Command = { id: ++this.sequence, kind: 'arm', submissionId, duringTurn, text, exact, ...this.unsent }
    return this.enqueue({ command, claimed: false, fallback, accepted, draft })
  }

  abort(turnId: string, fallback: () => void): boolean {
    if (!this.healthy() || this.pending.size >= 64) return false
    const command: Command = { id: ++this.sequence, kind: 'abort', turnId }
    return this.enqueue({ command, claimed: false, fallback })
  }

  /** The person stopped this message. True: the module drops it and answers. False: the terminal's
   *  key must stop it; a prompt the CLI then refuses is not typed instead. */
  stop(submissionId: string, dropped: () => void, tooLate: () => void): boolean {
    for (const { command, dropped } of this.pending.values()) {
      if ((command.kind !== 'submit' && command.kind !== 'steer') || command.submissionId !== submissionId) continue
      this.pending.get(command.id)!.stopped = dropped
      if (command.kind === 'submit') return false
    }
    if (!this.healthy() || this.pending.size >= 64) return false
    const command: Command = { id: ++this.sequence, kind: 'stop', submissionId }
    return this.enqueue({ command, claimed: false, accepted: dropped, fallback: tooLate })
  }

  /** Takes back a command that has delivered no text: an unclaimed one, or an arm without its ack. */
  withdrawSubmission(submissionId: string): boolean {
    for (const [id, pending] of this.pending) {
      const command = pending.command
      if (command.kind === 'abort' || command.kind === 'stop' || command.kind === 'fill') continue
      if (command.submissionId !== submissionId) continue
      if (command.kind !== 'arm' && pending.claimed) return false
      this.pending.delete(id)
      if (command.kind === 'arm') this.unsent = { unsent: submissionId, untyped: true }
      return true
    }
    return false
  }
}
