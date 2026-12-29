// What an engine switch leaves: a chat whose engine runs, or a chat that sleeps
// and has none (switch-sleeping-source.ts). The switch reads both the same way.
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { AttachmentReader } from '../conversation/media'
import type { ConversationManifest } from '../conversation/manifest'
import { type ConversationRef, unifiedLogPath } from '../conversation/conversation-ref'
import { startSegmentPump } from '../conversation/running-segment'
import { abandonHookSummary, holdHookSummary } from '../hooks/hook-notices'
import { keepSessionHooks, rememberSessionHooks } from '../hooks/session-end'
import { lifecycleLog } from '../logging/lifecycle'
import type { PtySession, SessionConfig } from '../types/pty'
import { engineDriver } from './engine-drivers'
import { closeToolNotificationStream } from './mcp-tool-notify'
import { retireSessionQueues, type RetiredSubmissions } from './session-exit-queue'
import { continueFrom } from './session-history-preview'
import { publishSessionTitle } from './session-io'
import { rejectPendingForSession } from './session-mcp-call'
import { sessions } from './session-registry'
import { isRetiring, retireSwitchedSession } from './session-retire'
import { carrySessionTitle } from './session-title'
import { replayStreams } from './stream-delivery'
import { forgetSwitchTurn, settleSwitchTurn } from './switch-turn'

/** What the joining engine takes from the chat: its place, its settings and its client's catalog. */
export type SwitchedChat = Pick<
  PtySession,
  | 'id'
  | 'tokenId'
  | 'cliConversationId'
  | 'settingsDir'
  | 'cwd'
  | 'model'
  | 'effort'
  | 'streamProtocol'
  | 'host'
  | 'bearerHash'
  | 'launchConfig'
  | 'conversation'
  | 'registeredTools'
  | 'registeredResources'
  | 'registeredResourceTemplates'
  | 'registeredPrompts'
> & { engine: AgentEngineId }

export interface SwitchSource {
  readonly chat: SwitchedChat
  /** Reads the files the person attached, on the machine they are on. */
  readonly attachments: PtySession | AttachmentReader
  /** What holds when the switch fails: the end of the reason the person reads. */
  readonly unchanged: string
  /** The switch began to stop it: it does not get the chat back. */
  readonly leaving: boolean
  /** The chat's shared log has all the engine has recorded so far. */
  flush(): void
  /** The words the client showed and `file` lacks; `interrupt` ends the turn first. */
  settleTurn(file: string | null, shownTurn: unknown, interrupt: boolean): ReturnType<typeof settleSwitchTurn>
  working(): boolean
  /** The client's copy of the chat ends here. */
  cut(): void
  /** The chat's first switch gave it a shared log; this engine's part of it is segment `index`. */
  joined(ref: ConversationRef, index: number): void
  stop(options?: { idle?: boolean }): Promise<void>
  /** The switch failed before `leaving`. */
  goOn(): void
  /** The joining session has the chat: this one lets go of the client. */
  release(next: PtySession, keepHistory: boolean, known: ConversationManifest | null): Released
  /** Over, whatever the outcome. */
  close(): void
}

export interface Released {
  carried: RetiredSubmissions
  /** The client keeps what it shows; the joining watcher goes on from here. */
  history?: SessionConfig['history']
}

export function runningSource(old: PtySession & { engine: AgentEngineId }): SwitchSource {
  const driver = engineDriver(old.engine)
  let shownEnd: Parameters<typeof continueFrom>[0]
  // The leaving instance's hook declarations; the switch's hook summary waits for its SessionEnd.
  rememberSessionHooks(old)
  holdHookSummary(old.id)
  return {
    chat: old,
    attachments: old,
    unchanged: 'The current engine is still running.',
    get leaving() {
      return isRetiring(old)
    },
    flush: () => void old.segmentPump?.flush(),
    settleTurn: (file, shownTurn, interrupt) => settleSwitchTurn(old, driver, file, shownTurn, interrupt),
    working: () => Boolean(driver.switchTurn?.working(old)),
    cut: () => void (shownEnd = old.jsonlWatcher?.historyEnd?.()),
    joined(ref, index) {
      old.conversation = ref
      old.segmentPump = startSegmentPump(ref, undefined, index) ?? undefined
    },
    stop(options) {
      old.isRestarting = true
      return retireSwitchedSession(old, options)
    },
    goOn: () => replayStreams(old), // Deferred writes replay through the socket guards and can be dropped.
    release(next, keepHistory, known) {
      const sessionId = old.id
      // Its queue goes with it: what it never got moves on, what it got
      // unconfirmed goes back to the user (session-ws reports both).
      const carried = retireSessionQueues(old)
      old.isRestarting = true
      old.outputDebounce?.dispose()
      // A client that keeps its chat gets the joining watcher where the leaving one stopped in the same
      // unified log: no reload of what it shows. Otherwise (a first switch changes the file) it replays.
      const history =
        keepHistory && known && old.jsonlWatcher?.getFilePath() === unifiedLogPath(known)
          ? continueFrom(shownEnd)
          : undefined
      old.jsonlWatcher?.stop()
      old.statusLineWatcher?.stop()
      if (old.streamingProxy) {
        void old.streamingProxy.stop().catch(() => {})
        old.streamingProxy = undefined
      }
      rejectPendingForSession(sessionId, 'Engine switch')
      closeToolNotificationStream(sessionId)
      sessions.delete(sessionId)
      forgetSwitchTurn(sessionId)
      lifecycleLog('session_destroy', {
        sessionId,
        reason: 'engine_switch',
        ageMs: Date.now() - old.createdAt.getTime(),
      })
      carrySessionTitle(old, next, publishSessionTitle)
      return { carried, history }
    },
    close() {
      if (isRetiring(old)) return
      // Abandoned before the leaving engine stopped: it keeps the chat and its declarations.
      keepSessionHooks(old)
      abandonHookSummary(old.id)
    },
  }
}
