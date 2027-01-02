// The chat's commands that agy runs in its own terminal: /rewind and /resume in
// their panels, /clear and /compact. What agy did is read from its log and
// screen, and settles the command's receipt.
import { AGY_PROMPT_READY } from '../engine/antigravity-cli'
import type { AntigravityChat } from './antigravity-chat'
import type { AntigravityConversation } from './antigravity-conversation'
import { AntigravityNavigation, type NavigationOutcome } from './antigravity-navigation'
import { antigravityModeFrame } from './antigravity-permission-mode'
import { AntigravityRewindLog } from './antigravity-rewind-log'
import { CommandRefusalScreen } from './command-refusal-screen'
import { JournalActivity } from './journal-activity'
import { cliDebugLogPath } from './session-plugin-args'
import {
  driverNavigation,
  driverSettles,
  latchTerminalCommandOutcome,
  refuseTerminalCommand,
  settleTerminalCommand,
  terminalCommandProgress,
} from './terminal-command-receipts'
import type { TerminalInputScreen } from './terminal-input-screen'

/** agy 1.5.20's answer to /compact with nothing to compact (live 02.12). */
const NOTHING_TO_COMPACT = 'Nothing to compact yet'
const COMPACT_REFUSED = `Antigravity: ${NOTHING_TO_COMPACT.toLowerCase()}.`
const BUSY = 'Busy: the previous rewind or resume has not finished yet.'
const unconfirmed = (outcome: NavigationOutcome) =>
  outcome === 'busy' ? BUSY : 'The CLI did not confirm the result within 2 minutes.'

export class AntigravityTerminalCommands {
  // agy refused /compact with nothing to compact, and no model turn ran since:
  // a repeated /compact gets the same answer, which agy may draw at the same
  // place over the old one (no screen change to tell them apart).
  private nothingToCompact = false
  /** Clearing history completes before the CLI lazily creates its next UUID. */
  private clearedRewind: string | undefined
  private readonly rewindLog: AntigravityRewindLog
  private readonly resumeLog: AntigravityRewindLog
  private readonly rewind: AntigravityNavigation
  private readonly resume: AntigravityNavigation
  private readonly refusals: CommandRefusalScreen
  private journal: JournalActivity | undefined

  constructor(
    private readonly chat: AntigravityChat,
    private readonly conversation: AntigravityConversation,
    screen: TerminalInputScreen,
  ) {
    const log = cliDebugLogPath(chat.launch.settingsDir)
    this.rewindLog = new AntigravityRewindLog(log)
    this.resumeLog = new AntigravityRewindLog(log)
    this.rewind = new AntigravityNavigation(
      'rewind',
      (id, from) => {
        this.clearedRewind = undefined
        this.rewindLog.arm(from, id)
        queueMicrotask(() => this.look())
      },
      (id, outcome, from, to) => this.rewound(id, outcome, from, to),
      (id, allowText) =>
        this.progress(
          id,
          'Rewind: choose a point in the panel in the terminal (Open terminal), or press Esc there to cancel. Bridge confirms the result within 2 minutes.',
          allowText,
        ),
      screen,
    )
    this.resume = new AntigravityNavigation(
      'resume',
      (id, from, target) => {
        this.resumeLog.arm(from, id, target ?? null)
        queueMicrotask(() => this.look())
      },
      (id, outcome, from, to) => this.resumed(id, outcome, from, to),
      (id) => this.progress(id, 'Waiting for the CLI to open the conversation (up to 2 minutes).'),
      screen,
    )
    this.refusals = new CommandRefusalScreen(
      screen,
      NOTHING_TO_COMPACT,
      (id) => {
        this.nothingToCompact = true
        if (chat.session) refuseTerminalCommand(chat.session, 'compact', COMPACT_REFUSED, id)
      },
      AGY_PROMPT_READY,
      antigravityModeFrame,
    )
  }

  private get panelOpen(): boolean {
    return this.rewind.occupied || this.resume.occupied
  }

  /** The chat moves inside its history: agy's next conversation is not a new one. */
  get navigating(): boolean {
    return this.panelOpen || !!this.clearedRewind
  }

  /** Commands of the chat are admitted and followed from now on. */
  attach(): void {
    const session = this.chat.session!
    driverNavigation(session, (source) =>
      ['rewind', 'resume', 'clear'].includes(source) && this.panelOpen
        ? BUSY
        : source === 'compact' && this.nothingToCompact
          ? COMPACT_REFUSED
          : undefined,
    )
    driverSettles(session, (command) => {
      const from = this.chat.conversation?.nativeId ?? ''
      // Another conversation (resume, rewind, clear) may have something to compact.
      if (command.source !== 'compact') this.nothingToCompact = false
      if (command.source === 'compact') this.refusals.delivered(command)
      if (command.source === 'rewind') this.rewind.delivered(command.id, from, undefined, command.inputBoundary)
      if (command.source === 'resume') this.resume.delivered(command.id, from, command.target, command.inputBoundary)
    })
  }

  /** agy's own log and journals say how a rewind or a resume ended. */
  watchJournals(): void {
    this.journal = new JournalActivity(
      () => this.poll(),
      () => this.chat.diagnostic('rewind provenance unavailable'),
    )
    this.journal.watch(cliDebugLogPath(this.chat.launch.settingsDir))
    this.conversation.follow(this.journal)
  }

  /** A model turn ran: there is something to compact again. */
  turnStarted(): void {
    this.nothingToCompact = false
  }

  screenChanged(): void {
    if (this.panelOpen) this.look()
  }

  output(data: string, cols: number, rows: number): void {
    for (const navigation of [this.rewind, this.resume]) {
      navigation.resize(cols, rows)
      navigation.output(data)
    }
  }

  refresh(): void {
    this.rewind.refresh()
    this.resume.refresh()
  }

  dispose(): void {
    this.journal?.close()
    this.rewindLog.cancel()
    this.resumeLog.cancel()
    this.refusals.dispose()
    this.rewind.dispose()
    this.resume.dispose()
  }

  private look(): void {
    void this.journal?.signal()
  }

  private progress(id: string, text: string, allowText?: boolean): void {
    if (this.chat.session) terminalCommandProgress(this.chat.session, id, text, allowText)
  }

  private async rewound(id: string, outcome: NavigationOutcome, from: string, to: string): Promise<void> {
    const { session } = this.chat
    if (!session) return
    const refused = outcome === 'unconfirmed' || outcome === 'busy'
    if (!refused) latchTerminalCommandOutcome(session, id, { committed: true })
    if (outcome === 'new-conversation') await this.conversation.adopt({ conversationId: to })
    if (refused) refuseTerminalCommand(session, 'rewind', unconfirmed(outcome), id)
    else settleTerminalCommand(session, 'rewind', from, Date.now(), id)
    if (outcome === 'history-cleared') this.clearedRewind = id
    else this.rewindLog.cancel(id)
  }

  private async resumed(id: string, outcome: NavigationOutcome, from: string, to: string): Promise<void> {
    const { session } = this.chat
    if (!session) return
    if (outcome === 'new-conversation' || outcome === 'applied') {
      latchTerminalCommandOutcome(session, id, { committed: true })
      await this.conversation.adopt({ conversationId: to })
      settleTerminalCommand(session, 'resume', to, Date.now(), id)
    } else if (outcome === 'unchanged') {
      latchTerminalCommandOutcome(session, id, { committed: true })
      settleTerminalCommand(session, 'resume', from, Date.now(), id)
    } else refuseTerminalCommand(session, 'resume', unconfirmed(outcome), id)
    this.resumeLog.cancel(id)
    this.conversation.identity.cancelled()
  }

  /** The time of the next look, when one is due without a change on disk. */
  private async poll(): Promise<number | undefined> {
    const { chat, rewind, resume, rewindLog, resumeLog } = this
    if (chat.exited || !this.navigating) return
    const owner = chat.conversation
    const [fork, resumed, observation] = await Promise.all([
      rewindLog.poll(),
      resumeLog.poll(),
      owner?.transcript.observation(),
    ])
    if (chat.exited) return
    if (fork) {
      if (fork.requestId === this.clearedRewind) {
        await this.conversation.adopt({ conversationId: fork.to })
        rewindLog.cancel(fork.requestId)
        this.clearedRewind = undefined
      } else rewind.confirm(fork)
    }
    if (rewindLog.rootExited) rewind.rootExited()
    if (resumed) resume.confirm(resumed)
    const drained =
      rewindLog.caughtUp &&
      resumeLog.caughtUp &&
      (!chat.conversation || (chat.conversation === owner && !!observation?.caughtUp))
    const checkpoint = `${rewindLog.checkpoint}:${resumeLog.checkpoint}:${owner?.nativeId}:${observation?.checkpoint}`
    try {
      await rewind.poll(checkpoint, Date.now(), drained)
      await resume.poll(checkpoint, Date.now(), drained)
    } catch {
      chat.diagnostic('navigation publication unavailable; retrying')
    }
    const deadlines = [rewind.nextWake(drained), resume.nextWake(drained)].filter(
      (value): value is number => value !== undefined,
    )
    return deadlines.length ? Math.min(...deadlines) : undefined
  }
}
