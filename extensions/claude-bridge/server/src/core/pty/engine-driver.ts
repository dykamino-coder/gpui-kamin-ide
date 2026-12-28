// The core owns admission, settings, the transcript chain and switching. A driver starts its
// process, repairs native history and gives resume parameters; its PtySession owns the process.
import type { WebSocket as WS } from 'ws'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { ConversationContinuation } from '../conversation/continuation'
import type { NativeCapacity } from '../engine/native-capacity'
import type { ConversationManifest, ConversationSegment } from '../conversation/manifest'
import type { PtySession, SessionConfig } from '../types/pty'
import type { ResumeSettings, SettingsChange, SettingsOutcome } from './engine-settings'
import type { TerminalInputGrammar } from './terminal-input-screen'

/** Configuration refusal is recoverable without discarding the transport. */
export class EngineConfigurationError extends Error {}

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
  pluginsLinked?(fingerprint: string): void
  ws: WS
  userName: string
  tokenId: string
  /** The chat's launch config; `resumeConversationId`: the native id to continue (native resume only). */
  config: SessionConfig
  /** Id for a session the core placed (its fresh directory is named by it). */
  sessionId: string
  settingsDir: string
  settingsDirSource: 'found' | 'fresh' | 'fresh_not_found' | 'reuse'
  /** The folder did not exist before this launch: only then may a failed
   *  launch remove it. A found, reused or prepared folder is never removed. */
  ownsSettingsDir: boolean
  /** The id the client asked to resume, before the chain or a fallback moved it. */
  requestedResumeId: string | undefined
  resumeNotFound: boolean
  /** The multi-engine conversation the session runs a segment of. */
  manifest: ConversationManifest | null
  host: EngineSessionHost
  signal?: AbortSignal
}

export type { ResumeSettings, SettingsChange, SettingsOutcome }

export interface EngineDriver {
  readonly id: AgentEngineId
  /** Native history navigation; terminal drivers keep their existing protocol. */
  navigation?(
    session: PtySession,
    arguments_: string,
    requestId: string,
  ): Promise<import('@kamin/bridge-submissions/navigation').NavigationPanel>
  navigationBusy?(session: PtySession): boolean
  /** Normal turn interruption and authoritative native completion, before an
   * engine switch retires the process. The core bounds the wait. */
  readonly switchTurn?: {
    working(session: PtySession): boolean
    interrupt(session: PtySession): void | Promise<void>
  }
  readonly inputGrammar?: TerminalInputGrammar
  /** Why the agent that made a Bridge tool call may not use that tool (its own limit), if it may not. */
  toolLimit?(session: PtySession, tool: string, params: unknown): Promise<string | undefined>
  /** Stable identity across turns, distinct for each child. */
  fileCaller?(session: PtySession, params: unknown, name: string, input: Record<string, unknown>): string | undefined
  /** The model context a Bridge tool call came from: its name (one per agent and
   *  compaction), or the ids of the rules it already has. */
  callContext?(params: unknown, session: PtySession): string | Set<string> | undefined
  /** Gateway-owned plan approval, for engines without a native plan review tool. */
  planModeGateway?(session: PtySession, mode: string, signal: AbortSignal): Promise<void>
  /** Only commands with a driver-owned completion signal may wait for it. */
  readonly terminalCommands?: Readonly<Record<string, 'resume' | 'clear' | 'compact' | 'rewind'>>
  /** Commands the CLI runs at once while a turn goes on; it keeps every other one until the turn ends. */
  readonly turnCommands?: ReadonlySet<string>
  /** With no argument these commands open a picker, without a completion event. */
  readonly terminalCommandRequiresArgument?: readonly string[]
  /** A fresh ready prompt without a completion closes these commands as refused. */
  readonly terminalCommandPromptFallback?: readonly string[]
  /** Local informational commands that open terminal panels. Chat never types
   * these commands. Content must come from the CLI; absent/failed sources give
   * an honest terminal-only response. Arguments never become model prompts. */
  readonly informationCommands?: Readonly<
    Record<
      string,
      {
        opensPanel: true
        /** Render the same conversation catalog the chat command menu uses. */
        source?: 'session-menu'
        read?: (session: PtySession) => Promise<string>
      }
    >
  >
  /** Files and reload syntax belong to the engine, never to the sync route. */
  readonly userConfiguration?: {
    invalidate?(session: PtySession): void
    /** Capture under the source lock. Undefined keeps an identical queued generation. */
    prepare?(
      session: PtySession,
      revision?: string,
    ):
      | undefined
      | {
          activate(): void
          apply(): boolean | void
          submitted?(): void
          dispose(): void
        }
    /** Validate the attached host's snapshot before allowing the next turn. */
    verifyAttach?(session: PtySession, config: SessionConfig): void | Promise<void>
    readonly pluginsAtLaunch?: boolean
    readonly applyAtIdle?: boolean
    readonly reloadSkillsCommand?: string
    /** A failed overlay can still be reloaded from its last intact snapshot. */
    readonly retainOnRefreshFailure?: boolean
    /** True when discoverable commands/skills/agents changed. */
    refresh(session: PtySession): boolean | void
  }
  readonly permissionModes?: import('./permission-mode-change').PermissionModes
  /** Brings a live session up to the configuration of a host reattaching to
   *  it, after `userConfiguration.verifyAttach`. Failures retry in the background
   *  while the stream stays attached and the next turn waits. */
  reattach?(session: PtySession, config: SessionConfig): Promise<void>
  /** Bound transport replay precedes ready-state publication after configuration. */
  reattached?(session: PtySession, phase: 'bound' | 'ready'): void
  /** Launch-phase contract (launch-phase.ts): how long a held message waits
   *  for the CLI's first prompt and what its sender is told then. null: no
   *  message is held for a prompt of this engine (it has its own bounded hand-off). */
  readonly firstPrompt: import('./launch-phase').FirstPromptContract | null
  /** Whether `launch` continues a native conversation id. */
  readonly resume: 'native' | 'unsupported'
  /** The driver chooses where the live stream comes from; the journal stays the history. */
  readonly liveSource?: 'proxy' | 'transcript'
  /** The model and effort a stopped chat goes on with, as its next start resolves them; absent: nothing says. */
  resumeSettings?(settingsDir: string, nativeId: string): ResumeSettings
  /** Prepares a native session that has no manifest; repairing its format is up to the engine. */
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
  /** How the engine's idle native session of a conversation is brought up to
   *  the unified log (conversation/continuation.ts). Absent: what it missed
   *  reaches it as a hidden block with the next user turn. */
  readonly continuation?: ConversationContinuation
  /** Where the engine keeps the marker of an in-engine model switch and how it
   *  is undone (model-switch-record.ts). Absent: nothing beyond the log. */
  readonly modelSwitch?: import('./model-switch-native').ModelSwitchRecording
  /** Capacity of the exact selected model, from the native catalog/status. */
  nativeCapacity?(model: string | null): Promise<NativeCapacity>
  /** The native session a started session has open (its own new one
   *  included), for a continuation that writes it then (syncOpen). */
  openedNativeId?(session: PtySession): string | null
  /** The chat's effort as this engine takes it after a switch; undefined: the
   *  engine's own default. */
  switchEffort(effort: string): string | undefined
  /** Picks during a turn replace one desired settings record. Resolve that
   * record through changeSettings and restart with it once the turn ends. */
  readonly settingsAtIdle?: boolean
  /** The saved choices a pick rewrites when the running chat takes it; absent: a restart applies it. */
  readonly inPlace?: Partial<Record<'model' | 'effort', readonly ('model' | 'effort')[]>>
  /** The CLI's own `/model <name>` and `/effort <level>` are picks of the chat's
   *  selector (typed-settings.ts). `modelAlias`: the model a name outside the
   *  catalog stands for; `autoEffort`: `/effort auto` is the model's default level. */
  readonly typedSettings?: { modelAlias?(name: string): string | undefined; autoEffort?: boolean }
  /** Change the running chat's model or effort. The driver decides how: in
   *  place (a live CLI command, a per-turn setting) or by a restart with launch
   *  flags; the core does the bookkeeping and the restart. */
  changeSettings(
    session: PtySession,
    change: SettingsChange,
    write: (text: string) => boolean,
  ): Promise<SettingsOutcome>
  /** Completes the engine's native transcript, where Bridge writes it, from the
   *  engine's own store: an engine that died left there what nobody has read yet.
   *  No session of the conversation runs. Absent: the engine writes its transcript itself. */
  completeTranscript?(settingsDir: string, nativeId: string): void | Promise<void>
  /** False: the native conversation `nativeId` cannot be resumed (it was never
   *  written), so a restart starts the chat afresh. Absent: assumed resumable. */
  hasNativeConversation?(settingsDir: string, nativeId: string): boolean | Promise<boolean>
  /** The leaving session's chat got a logical id on its first switch. */
  conversationAssigned?(
    chat: Pick<PtySession, 'tokenId' | 'settingsDir' | 'cliConversationId' | 'launchConfig' | 'conversation'>,
    conversationId: string,
  ): void
  /** The conversation was deleted: drop what the engine kept for it. */
  forgetConversation?(tokenId: string, conversationId: string): void
  /** A deleted conversation ran native conversation `nativeId` from session
   *  directory `settingsDir` (each segment, and the chat's own directory with
   *  its id): drop the engine's own copy kept outside that directory. Called
   *  for every driver before the directories go; a driver acts only on a
   *  conversation its own record in `settingsDir` names. */
  forgetNative?(settingsDir: string, nativeId: string): Promise<void>
  /** The engine's models for the chat's model selector (ws `engine:models`).
   *  A driver may preview the available list while discovering its default.
   *  Return that same array if unchanged to avoid a duplicate reply. */
  listModels?(preview?: (models: EngineModel[]) => void): Promise<EngineModel[]>
  /** The selector list together with whether this server can run the engine
   *  at all; takes precedence over listModels. */
  modelCatalog?(): Promise<EngineModelCatalog>
}

/** One model of an engine's selector list (the shape of the codex list). */
export interface EngineModel {
  /** Stable id of the entry (a model family for an engine with effort variants). */
  id: string
  /** The model id a pick sends with session:change-model. */
  model: string
  displayName: string
  description: string
  isDefault: boolean
  defaultReasoningEffort: string | null
  reasoningEfforts: string[]
  capacity?: NativeCapacity
  /** Font Awesome icon of the entry in the selector; absent: the engine's. */
  icon?: string
  /** The model id of each level, for an entry whose levels are variants of its
   *  id: a pick of another entry keeps the chat's level this way. */
  efforts?: Record<string, string>
}

/** ws `engine:models`: the list, or why the engine cannot run here. */
export interface EngineModelCatalog {
  models: EngineModel[]
  /** This server cannot run the engine (not installed, does not start). */
  unavailable?: string | null
  /** The engine's account is not signed in: the reason the chat shows. */
  signedOut?: string | null
  error?: string
}

/** Continuing a conversation its engine cannot resume: refused honestly
 *  instead of starting an empty chat under the old id. */
export class EngineResumeUnsupportedError extends Error {
  constructor(readonly engine: AgentEngineId) {
    super(`The ${engine} engine cannot resume a conversation`)
    this.name = 'EngineResumeUnsupportedError'
  }
}
