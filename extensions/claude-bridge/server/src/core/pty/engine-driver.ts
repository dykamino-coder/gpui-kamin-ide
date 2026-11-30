// ============================================================================
// What the session core asks of an agent engine's driver.
//
// The core (session-core.ts) owns the settings directory and its compact
// chain, the conversation manifest, the choice of engine, admission, the
// sessions map, teardown and the engine switch. How an engine is started —
// Claude CLI in a PTY, the codex app-server behind a virtual PTY — is the
// driver's: it returns a PtySession whose `pty` owns the process.
//
// Ремонт родного журнала и параметры возобновления принадлежат драйверу;
// ядро перезапускает сеанс с прежним движком и его конфигурацией.
// ============================================================================

import type { WebSocket as WS } from 'ws'
import type { AgentEngineId } from '../../shared/agent-events'
import type { ConversationManifest, ConversationSegment } from '../conversation/manifest'
import type { PtySession, SessionConfig } from './types'

/** Services of the core a driver's session needs. */
export interface EngineSessionHost {
  /** Put the session in the sessions map and release its admission slot. */
  register(session: PtySession): void
  /** The process ended: the same finalizer every engine's exit goes through. */
  finalizeExit(sessionId: string, exitCode: number): void
  recordCompactLink(oldId: string, newId: string): void
  followCompactLinks(conversationId: string): string
  /** Remove a settings directory the failed start created. */
  cleanupSessionDir(dir: string): void
}

export interface EngineLaunch {
  ws: WS
  userName: string
  tokenId: string
  /** The chat's launch config; `resumeConversationId` is the native id to
   *  continue (only for a driver with native resume). */
  config: SessionConfig
  /** Id for a session the core placed (its fresh directory is named by it). */
  sessionId: string
  settingsDir: string
  settingsDirSource: 'found' | 'fresh' | 'fresh_not_found' | 'reuse'
  /** The id the client asked to resume, before the chain or a fallback moved it. */
  requestedResumeId: string | undefined
  resumeNotFound: boolean
  /** The multi-engine conversation the session runs a segment of. */
  manifest: ConversationManifest | null
  host: EngineSessionHost
  signal?: AbortSignal
}

export interface EngineDriver {
  readonly id: AgentEngineId
  /** Whether `launch` continues a native conversation id. */
  readonly resume: 'native' | 'unsupported'
  /** Источник живого потока выбирает драйвер; журнал остаётся историей. */
  readonly liveSource?: 'proxy' | 'transcript'
  /** Подготовка родного сеанса без манифеста; ремонт формата принадлежит движку. */
  prepareNativeResume?(settingsDir: string, nativeId: string): Promise<unknown>
  /** Start the session. The driver must, as both current drivers do:
   *  - call `host.register(session)` once the session exists (the core then
   *    names its engine, maps it and releases admission); a start that fails
   *    after that is torn down by the core;
   *  - give it a `pty` whose `kill()` stops the engine politely, a second
   *    `kill('SIGKILL')` hard, and whose exit calls `host.finalizeExit`;
   *  - emit `session:created` on the event bus;
   *  - write the native transcript where `nativeTranscriptPath` of its
   *    settings directory and native id points (the segment pump and resume
   *    read it there), and set `attachTranscript` when the config defers it. */
  launch(launch: EngineLaunch): Promise<PtySession>
  /** Ready a segment's native transcript before it is resumed. False: it is
   *  gone, the segment continues in a new session with the conversation. */
  prepareSegmentResume?(segment: ConversationSegment, config: SessionConfig): Promise<boolean>
  /** The chat's effort as this engine takes it after a switch; undefined: the
   *  engine's own default. */
  switchEffort(effort: string): string | undefined
  /** The leaving session's chat got a logical id on its first switch. */
  conversationAssigned?(session: PtySession, conversationId: string): void
  /** The conversation was deleted: drop what the engine kept for it. */
  forgetConversation?(tokenId: string, conversationId: string): void
}

/** Continuing a conversation its engine cannot resume: refused honestly
 *  instead of starting an empty chat under the old id. */
export class EngineResumeUnsupportedError extends Error {
  constructor(readonly engine: AgentEngineId) {
    super(`The ${engine} engine cannot resume a conversation`)
    this.name = 'EngineResumeUnsupportedError'
  }
}
