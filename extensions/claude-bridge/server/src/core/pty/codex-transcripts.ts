// The files of a ChatGPT chat's threads: the journal of the current one, its
// /rewind state beside it, its subagents' transcripts, and the threads the
// chat left and can return to.
import fs from 'node:fs'
import path from 'node:path'
import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import type { CodexAgentSession } from '../codex/codex-session'
import { CodexNavigation } from '../codex/navigation'
import { NavigationStore } from '../codex/navigation-store'
import { restoreSubagentHistory } from '../codex/subagent-history'
import { CodexSubagentTranscripts } from '../codex/subagent-transcripts'
import { transcriptIdOf } from '../conversation/native-paths'
import { warnLog } from '../logging'
import type { PtySession } from '../types/pty'
import { choiceFile, loadCodexChoice, writeCodexChoice } from './codex-choice'
import { CodexJournal, describeUnsaved, type JournalHooks } from './codex-journal'
import { CodexNavigationProjection } from './codex-navigation-projection'
import { firstPrompt } from './codex-resume-first-prompt'
import { PersonWaits } from './person-waits'
import { sendActionError } from './session-error'

/** How long the end of a chat waits for rows its disk refuses. */
const JOURNAL_CLOSE_MS = 5_000

export class CodexTranscripts {
  /** The current thread's transcript (another one after /clear or /resume). */
  journal: CodexJournal
  /** /rewind of the current thread. */
  navigation: CodexNavigation
  /** The thread's subagents write their own transcripts beside the thread's. */
  subagents: CodexSubagentTranscripts
  private readonly waits: PersonWaits
  /** Aborted at the end of the chat: refused rows are not retried after it. */
  private readonly over = new AbortController()
  private childrenOver = new AbortController()
  private closing: Promise<void> | undefined

  constructor(
    private readonly session: PtySession,
    file: string,
    private readonly cwd: string | undefined,
    private readonly chat: {
      agent(): CodexAgentSession
      busy(): boolean
      /** An event is in the journal, or could not be written. */
      observe(event: AgentEvent, written: boolean): void
    },
  ) {
    this.waits = new PersonWaits(session)
    this.journal = this.openJournal(file)
    this.navigation = this.openNavigation()
    this.subagents = this.openChildren(file)
  }

  private openChildren(file: string): CodexSubagentTranscripts {
    return new CodexSubagentTranscripts(
      () => file,
      this.cwd,
      AbortSignal.any([this.over.signal, this.childrenOver.signal]),
      () => this.chat.agent().host,
    )
  }

  get file(): string {
    return this.journal.file
  }

  /** The chat goes on with another thread; every thread of the chat is
   *  projected into the same directory. */
  open(threadId: string, model: string | null | undefined): void {
    const file = path.join(path.dirname(this.file), `${threadId}.jsonl`)
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.appendFileSync(file, '', { mode: 0o600 })
    } catch (error) {
      warnLog('codex transcript not created', { sessionId: this.session.id, error: String(error) })
    }
    // A thread left by /clear or /resume gets its history back on resume.
    // Do not keep a retry loop and a former session alive for each switch.
    this.childrenOver.abort()
    this.childrenOver = new AbortController()
    this.journal = this.openJournal(file, model)
    this.subagents = this.openChildren(file)
    this.navigation = this.openNavigation()
  }

  /** The subagents the thread spawned in earlier runs show as finished agents,
   *  beside the transcript the thread has now (a later /clear keeps them there). */
  restoreSubagents(agent: CodexAgentSession): void {
    const threadId = agent.conversationId()
    if (!threadId) return
    const { file } = this
    const transcripts = new CodexSubagentTranscripts(() => file, this.cwd, this.over.signal)
    void restoreSubagentHistory(agent.host, threadId, transcripts, agent.subagents.ids)
  }

  /** The threads this chat started (Bridge keeps a choice record for each),
   *  newest first, with the first prompt of each, except the current one. */
  saved(): Array<{ id: string; prompt: string; at: number }> {
    const dir = path.dirname(this.file)
    const current = this.chat.agent().conversationId()
    let names: string[]
    try {
      names = fs.readdirSync(dir).filter((name) => transcriptIdOf(name))
    } catch {
      return []
    }
    const threads: Array<{ id: string; prompt: string; at: number }> = []
    for (const name of names) {
      const id = name.slice(0, -'.jsonl'.length)
      if (id === current || !fs.existsSync(choiceFile(this.session.settingsDir, id))) continue
      const file = path.join(dir, name)
      try {
        threads.push({ id, prompt: firstPrompt(file), at: fs.statSync(file).mtimeMs })
      } catch {
        /* removed meanwhile */
      }
    }
    return threads.sort((a, b) => b.at - a.at).slice(0, 20)
  }

  dispose(): void {
    this.waits.dispose()
    void this.close()
  }

  /** Rows still waiting for a picture or the disk get a last chance; after it
   *  nothing is retried, so the files of a deleted chat do not come back. */
  close(): Promise<void> {
    return (this.closing ??= this.journal.settled(JOURNAL_CLOSE_MS).then(() => this.over.abort()))
  }

  private openJournal(file: string, model?: string | null): CodexJournal {
    const about = { sessionId: this.session.id, file: path.basename(file) }
    const hooks: JournalHooks = {
      over: this.over.signal,
      refused: (error) => {
        warnLog('codex transcript append failed', { ...about, error: String(error) })
        sendActionError(this.session.ws, describeUnsaved(error))
      },
      lost: (rows) => warnLog('codex transcript rows lost', { ...about, rows }),
      complete: (entries) => this.waits.onto(entries),
      observe: (event, written) => this.chat.observe(event, written),
    }
    return new CodexJournal(file, this.cwd, hooks, model)
  }

  private openNavigation(): CodexNavigation {
    const { session, journal, chat } = this
    const projection = new CodexNavigationProjection(session, journal.file, (parent, turns) => {
      journal.rewound(parent, turns)
      const threadId = chat.agent().conversationId()
      if (threadId)
        writeCodexChoice(session.settingsDir, threadId, {
          ...loadCodexChoice(session.settingsDir, threadId),
          context: undefined,
        })
    })
    return new CodexNavigation(new NavigationStore(`${journal.file}.navigation-state`), () => chat.agent(), {
      busy: () => chat.busy() || journal.pending,
      hold: () => journal.hold(() => projection.hold()),
      prepare: (turnId) => projection.prepare(turnId),
      apply: () => projection.apply(),
    })
  }
}
