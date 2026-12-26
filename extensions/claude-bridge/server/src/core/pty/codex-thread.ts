// The app-server thread a ChatGPT chat runs on. It stays the chat's thread
// when its app-server restarts or is replaced, and gives way to another one
// on /clear, /resume and /branch.
//
// Field lesson: only a real process exit restarts anything — a completed turn
// (or a final report) leaves the app-server and the thread as they are.
import type { CodexHost } from '../codex/codex-host'
import type { CodexAgentSession } from '../codex/codex-session'
import { lifecycleLog } from '../logging/lifecycle'
import { registeredTimers } from '../utils/registered-timers'

const { setTimeout } = registeredTimers('core.pty.codex-thread')
const DEAD_NOTICE_GRACE_MS = 1_500

export interface CodexThreadHooks {
  /** Resume the thread on `host`, by default the runtime's current app-server. */
  reopen(threadId: string, model: string | null, host?: CodexHost): Promise<CodexAgentSession>
  /** Another thread for this chat (/clear: a new one; /resume: one of its own),
   *  on the runtime's current app-server, with the chat's current context. */
  open?(threadId: string | undefined, model: string | null): Promise<CodexAgentSession>
  /** The thread cannot continue: end the Bridge session with this code. */
  onDead(code: number): void
}

/** The chat, as its thread sees it. */
export interface ThreadChat {
  /** Hears the agent and the subagents it spawned; returns how to stop. */
  follow(agent: CodexAgentSession): () => void
  turnRuns(): boolean
  /** The app-server died: nothing more comes of the running reply. */
  cutOff(): void
  /** The thread runs again: no turn end will start a message that waited. */
  resumed(): void
  say(text: string, level: 'warning' | 'error'): void
}

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export class CodexThread {
  private offEvents: () => void = () => {}
  /** Set while the thread resumes on another app-server: submissions wait for it instead of failing. */
  private changing: Promise<void> | undefined
  /** The chat ends: a thread that opens now has nobody. */
  private over = false

  constructor(
    private readonly sessionId: string,
    private current: CodexAgentSession,
    private readonly hooks: CodexThreadHooks | undefined,
    private readonly chat: ThreadChat,
  ) {}

  /** The live agent (replaced after an app-server restart). */
  get agent(): CodexAgentSession {
    return this.current
  }

  get moving(): Promise<void> | undefined {
    return this.changing
  }

  listen(): void {
    this.offEvents = this.chat.follow(this.current)
  }

  dispose(): void {
    this.over = true
    this.offEvents()
  }

  /** Ends the thread for good (session teardown). */
  async stop(reason: string): Promise<void> {
    this.over = true
    await this.changing?.catch(() => undefined)
    await this.current.stop(reason)
  }

  /** The app-server exited: the thread resumes on a restarted one. */
  recover(code: number | null): void {
    if (this.changing || this.over || !this.hooks) return
    const threadId = this.current.conversationId()
    if (!threadId) return this.markDead(code)
    const { reopen } = this.hooks
    const ids = { sessionId: this.sessionId, conversationId: threadId }
    this.chat.cutOff()
    this.chat.say('The ChatGPT app-server stopped. Restarting it and resuming this conversation…', 'warning')
    lifecycleLog('codex_recover_start', { ...ids, exitCode: code })
    let resumed = false
    this.changing = (async () => {
      try {
        const next = await reopen(threadId, this.current.model)
        if (this.over) {
          await next.stop('session destroyed')
          return
        }
        this.offEvents()
        this.goOnWith(next)
        this.chat.say(
          'Resumed the conversation on a restarted ChatGPT app-server. A reply that was in progress was cut off; send the message again if it is missing.',
          'warning',
        )
        lifecycleLog('codex_recover_done', ids)
        resumed = true
      } catch (error) {
        this.chat.say(`ChatGPT could not be restarted: ${reasonOf(error)}`, 'error')
        lifecycleLog('codex_recover_failed', { ...ids, error })
        await this.endAfterNotice(code)
      } finally {
        this.changing = undefined
      }
      if (resumed) this.chat.resumed()
    })()
  }

  /** The app-server of this thread was replaced (the sign-in changed in the
   *  Codex terminal): between turns the thread moves to the runtime's current
   *  app-server, as a restart resumes it. codex lets one process write a
   *  thread, so the old one lets go of it first; if the new one still cannot
   *  take it, the chat stays where it was and moves at a later message. */
  leaveReplacedHost(): Promise<void> | undefined {
    if (this.changing || this.over || !this.hooks) return this.changing
    const old = this.current
    const threadId = old.conversationId()
    if (!threadId || !old.hostRetired || this.chat.turnRuns()) return undefined
    const { reopen } = this.hooks
    const oldHost = old.host
    const ids = { sessionId: this.sessionId, conversationId: threadId }
    lifecycleLog('codex_move_start', { ...ids, reason: old.hostRetired })
    this.changing = (async () => {
      try {
        this.offEvents()
        await old.stop('moved to the current app-server')
        await oldHost.closeIfReplacedAndUnused().catch(() => undefined)
        let next: CodexAgentSession
        try {
          next = await reopen(threadId, old.model)
        } catch (error) {
          if (!oldHost.alive) throw error
          next = await reopen(threadId, old.model, oldHost)
          lifecycleLog('codex_move_deferred', { ...ids, error })
        }
        if (this.over) {
          await next.stop('session destroyed')
          return
        }
        this.goOnWith(next)
        if (next.host !== oldHost) {
          this.chat.say("Continued this conversation on the server's current ChatGPT sign-in.", 'warning')
          lifecycleLog('codex_move_done', ids)
        }
      } catch (error) {
        this.chat.say(`ChatGPT could not continue on the server's current sign-in: ${reasonOf(error)}`, 'error')
        lifecycleLog('codex_move_failed', { ...ids, error })
        await this.endAfterNotice(null)
      } finally {
        this.changing = undefined
      }
    })()
    return this.changing
  }

  /** Another thread takes over: a saved one, or a new one. Its id and the one
   *  left; undefined when the chat ended meanwhile. */
  async replace(resumeThreadId: string | undefined): Promise<{ from: string | null; to: string } | undefined> {
    if (!this.hooks?.open) throw new Error('This chat cannot open another conversation.')
    const old = this.current
    const next = await this.hooks.open(resumeThreadId, old.model)
    const to = next.conversationId()
    if (this.over || !to) {
      await next.stop('session destroyed')
      return undefined
    }
    this.offEvents()
    await old.stop(resumeThreadId ? 'resumed another conversation' : 'cleared')
    this.goOnWith(next)
    return { from: old.conversationId(), to }
  }

  private goOnWith(next: CodexAgentSession): void {
    this.current = next
    this.offEvents = this.chat.follow(next)
  }

  /** Lets the transcript watcher deliver the reason before the session ends. */
  private async endAfterNotice(code: number | null): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, DEAD_NOTICE_GRACE_MS))
    this.markDead(code)
  }

  private markDead(code: number | null): void {
    this.hooks?.onDead(code ?? 1)
  }
}
