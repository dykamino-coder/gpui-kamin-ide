// The conversation agy runs and its transcript in the chat: which one it is,
// what of it the chat has read, and what Bridge adds to it.
import path from 'node:path'
import { nativeTranscriptPath } from '../conversation/native-paths'
import { runObservedLifecycle } from '../hooks/bridge-lifecycle'
import { warnLog } from '../logging'
import type { AntigravityChat, AntigravityOwner } from './antigravity-chat'
import { AntigravityConversationIdentity } from './antigravity-conversation-identity'
import { antigravityImports } from './antigravity-journal'
import { AGY_MODE_COMMANDS, AGY_PERMISSION_MODES } from './antigravity-launch-modes'
import { PlannerReader, antigravityThinking, antigravityThinkingExpanded } from './antigravity-thinking'
import { antigravityTitle } from './antigravity-title'
import { AntigravityTranscript } from './antigravity-transcript'
import { noteTranscript, validAntigravityId } from './antigravity-transcript-path'
import { ImageProgress } from './image-progress'
import type { JournalActivity } from './journal-activity'
import { leaveSharedConversation } from './leave-conversation'
import { readModelSelection, rememberModelSelection } from './model-selection'
import { retainModeSelection } from './permission-selections'
import { PersonWaits } from './person-waits'
import { declareConversationIdentity } from './session-conversation-identity'
import { publishSessionTitle, sendToClient } from './session-io'
import { attachSessionJsonlWatcher } from './session-jsonl-wiring'
import { settleTerminalCommand } from './terminal-command-receipts'

interface Ports {
  /** The chat moves inside its history: the next conversation is not a new one. */
  navigating(): boolean
  adopted(): void
}

export class AntigravityConversation {
  readonly identity = new AntigravityConversationIdentity()
  /** A conversation agy named is not published yet: its tools wait. */
  publishing = false
  private waits: PersonWaits | undefined
  private committed: boolean
  private watching = false
  private failed = false
  private readonly images = new ImageProgress()
  private readonly planner: PlannerReader
  private journal: JournalActivity | undefined
  private stopWatching: (() => void) | undefined

  constructor(
    private readonly chat: AntigravityChat,
    private readonly ports: Ports,
  ) {
    this.committed = !chat.launch.config.deferTranscript
    this.planner = new PlannerReader(chat.appDir)
  }

  /** The conversation agy runs, from any hook or status line that names it.
   *  Bridge derives the path of its transcript from the checked id instead of
   *  reading a path from the payload, so a path agy reports in another form (it
   *  never matched on the acceptance server: every hook was refused) cannot stop
   *  the chat. */
  adopt(payload: Record<string, unknown>): void {
    const { chat } = this
    const { settingsDir, host } = chat.launch
    const id = payload.conversationId ?? payload.conversation_id
    if (!id) return
    if (!validAntigravityId(id)) throw new Error('Invalid native id')
    if (chat.conversation?.nativeId === id && !this.publishing) return
    this.publishing = true
    // agy's /clear runs a new conversation in the same process (live 1.5.20); its next hook or
    // status line names it. The one left keeps its projection, the new one gets its own.
    const left = chat.conversation?.nativeId
    if (left) {
      this.drain(true)
      chat.diagnostic('native conversation changed')
    }
    const transcript = this.transcriptOf(id, noteTranscript(chat.appDir, settingsDir, id))
    const { session } = chat
    if (!session) throw new Error('Session not registered')
    // /clear starts an independent history: no compaction link leads to it.
    if (left && !this.ports.navigating()) leaveSharedConversation(session, id, true)
    transcript.waits = this.waits ??= new PersonWaits(session)
    declareConversationIdentity(session, id, host.recordCompactLink, false)
    if (left && this.watching && !session.conversation) session.jsonlWatcher?.followFixedTranscript?.(transcript.output)
    const previous = chat.conversation
    chat.conversation = { nativeId: id, transcript }
    try {
      this.watch()
      this.drain(true)
    } catch (error) {
      chat.conversation = previous
      throw error
    }
    this.watchJournal()
    this.identity.committed()
    this.publishing = false
    // A startup or previous-generation usage read can finish after adoption;
    // its publication is discarded, so request one for the new owner too.
    this.ports.adopted()
    // The new conversation is the receipt of a terminal-delivered /clear: without it
    // the chat's queue kept /clear pending (live 02.12, terminal-command-receipts.ts).
    if (left) settleTerminalCommand(session, 'clear', id)
    this.keepChoices(id)
  }

  /** agy's journal of the conversation is read again on each of its changes. */
  follow(journal: JournalActivity): void {
    this.journal = journal
    for (const side of ['', '-wal', '-journal'])
      journal.watch(path.join(this.chat.appDir, 'conversation_summaries.db' + side), () => this.drain())
    this.watchJournal()
  }

  /** The chat's history is ready for the transcript (after an engine switch). */
  commit(): void {
    this.committed = true
    this.watch()
  }

  drain(required = false): void {
    const { chat } = this
    const owner = chat.conversation
    try {
      if (owner) this.read(owner)
      this.failed = false
    } catch (error) {
      // The next drain reads again. One report per run of failures: the chat is
      // told when the projection stops, not on every poll while it is down.
      const first = !this.failed
      this.failed = true
      if (first) {
        chat.diagnostic('transcript projection stopped; native file retained')
        warnLog('Antigravity transcript projection stopped', { sessionId: chat.launch.sessionId })
        this.showError('Antigravity transcript projection stopped; inspect the native console.')
      }
      if (required) throw error
    }
  }

  turnStarted(): void {
    this.drain()
    if (!this.failed) this.chat.conversation?.transcript.turnStarted()
  }

  // A note about the turn in the chat's history (a system record, as ChatGPT has);
  // without a journal it is a session message, so that the error is not lost.
  note(kind: string, level: 'info' | 'error', text: string, interrupted = false): void {
    const { conversation } = this.chat
    try {
      if (conversation && !this.failed) {
        conversation.transcript.note(kind, level, text, interrupted)
        return
      }
    } catch {
      this.chat.diagnostic('turn note not projected')
    }
    if (level === 'error') this.showError(text)
  }

  close(): void {
    this.waits?.dispose()
    this.drain()
    this.planner.close()
  }

  private showError(error: string): void {
    const { session } = this.chat
    if (session) sendToClient(session.ws, { type: 'session:error', sessionId: session.id, error })
  }

  private read(owner: AntigravityOwner): void {
    const { chat } = this
    const current = () => chat.conversation === owner
    owner.transcript.drain()
    if (chat.session && current()) this.images.update(chat.session, !!owner.transcript.generatingImage)
    const preview = this.planner.read(owner.nativeId, chat.inTurn && !chat.exited)
    if (preview && current()) owner.transcript.preview(preview)
    const expanded = current() ? antigravityThinkingExpanded(chat.appDir) : undefined
    if (expanded !== undefined) owner.transcript.thinkingDisplay(expanded)
    if (!current() || !chat.session) return
    const title = antigravityTitle(chat.appDir, owner.nativeId)
    if (!title || !current()) return
    owner.transcript.title(title)
    publishSessionTitle(chat.session, title, 'ai')
  }

  private transcriptOf(id: string, input: string): AntigravityTranscript {
    const { chat } = this
    const { appDir } = chat
    const output = nativeTranscriptPath({ settingsDir: chat.launch.settingsDir, nativeId: id })!
    const transcript = new AntigravityTranscript(
      input,
      output,
      id,
      (reason) => chat.diagnostic(reason),
      AGY_MODE_COMMANDS,
      antigravityImports(id),
    )
    transcript.thinking = (index) => antigravityThinking(appDir, id, index)
    transcript.streaming = (entry) => {
      const { session } = chat
      if (session && chat.conversation?.transcript === transcript)
        sendToClient(session.ws, { type: 'streaming:entry', sessionId: session.id, entry })
    }
    // agy's /compact keeps the conversation and writes a compaction step
    // (live 1.5.20, 02.12): that step is the receipt of the chat's /compact,
    // and the boundary says it was asked for, as Claude's manual compaction.
    // Projecting the step is Bridge's fact of the compaction: PostCompact.
    transcript.compactTrigger = () => {
      const { session } = chat
      const trigger = session && settleTerminalCommand(session, 'compact', id) ? 'manual' : 'auto'
      if (session) void runObservedLifecycle(session, { event: 'PostCompact', trigger })
      return trigger
    }
    return transcript
  }

  private watch(): void {
    const { session, conversation, launch } = this.chat
    if (!this.committed || this.watching || !session || !conversation) return
    attachSessionJsonlWatcher(session, { ...launch.config, deferTranscript: false }, 0, {
      engine: 'antigravity',
      fixedTranscript: conversation.transcript.output,
      recordCompactLink: launch.host.recordCompactLink,
    })
    this.watching = true
  }

  private watchJournal(): void {
    this.stopWatching?.()
    const input = this.chat.conversation?.transcript.input
    this.stopWatching = input === undefined ? undefined : this.journal?.watch(input, () => this.drain())
  }

  /** The model and the mode picked for this chat stay with its conversation. */
  private keepChoices(id: string): void {
    const { chat } = this
    const { session } = chat
    if (!session) return
    // The conversation's choice from its first hook on: a turn that fails before
    // any answer (a quota error) leaves no row to read the model back from.
    const picked = session.launchConfig?.model
    if (picked && readModelSelection(id)?.model !== picked) rememberModelSelection(id, picked)
    // A mode picked before agy named the conversation (a new chat, an engine
    // switch, an empty chat started afresh) is kept for its cold resume too.
    const mode = session.launchConfig?.permissionMode
    if (!mode || mode === 'default' || !AGY_PERMISSION_MODES.includes(mode)) return
    try {
      retainModeSelection(session.tokenId, session.conversation?.id ?? id, mode, [chat.launch.settingsDir, id])
    } catch (error) {
      chat.diagnostic('permission mode not kept', { error: (error as Error).message.slice(0, 120) })
    }
  }
}
