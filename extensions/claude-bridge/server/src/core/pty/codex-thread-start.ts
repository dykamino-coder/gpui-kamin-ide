// How the threads of one ChatGPT chat start: with which model, effort, mode,
// tools and instructions, at the chat's start and each time it opens another
// thread or resumes on another app-server.
import type { CodexHost } from '../codex/codex-host'
import { CodexAgentSession } from '../codex/codex-session'
import { classifyCodexError, describeCodexError, isThreadNotFound } from '../codex/codex-errors'
import type { CodexRuntime } from '../codex/codex-runtime'
import { collaborationModes } from '../codex/collaboration-modes'
import { JsonRpcError } from '../codex/jsonrpc'
import type { CodexSessionOptions } from '../codex/session-options'
import { warnLog } from '../logging'
import type { PtySession, SessionConfig } from '../types/pty'
import { loadCodexChoice, writeCodexChoice, type CodexChoice } from './codex-choice'
import { codexEffort } from './codex-effort'
import { developerInstructions } from './codex-instructions'
import { codexModel, effectiveEffort, modelLine, startedContext } from './codex-session-context'
import { codexTranscriptPath, transcriptHasTurns } from './codex-transcript-state'
import { ResumeNotFoundError } from './session-resume-not-found'
import { startupStep } from './session-startup'

export interface CodexPlacement {
  settingsDir: string
  /** Thread to resume (the conversation id the client holds). */
  resumeThreadId?: string
  resumeNotFound: boolean
}

export interface CodexThreadChat {
  id: string
  config: SessionConfig
  placement: CodexPlacement
  runtime: CodexRuntime
  /** The app-server the chat starts on. */
  host: CodexHost
  projectsDir?: string
  threadConfig: CodexSessionOptions['threadConfig']
  elicit: CodexSessionOptions['elicit']
}

/** How the chat's first thread was opened. */
export interface OpenedThread {
  agent: CodexAgentSession
  transcript: string
  /** The level the chat runs on; none: codex offers none for the model. */
  effort: string | undefined
  /** It goes on with the thread it was asked to resume. */
  resumed: boolean
  resumeNotFound: boolean
  /** The chat to resume never ran a turn; it continues on a new thread. */
  freshThread: boolean
}

const joined = (instructions: string, line: string): string => [instructions, line].filter(Boolean).join('\n\n')
const stopLate = (late: CodexAgentSession) => late.stop('startup_aborted')

export class CodexThreadStart {
  private constructor(
    private readonly chat: CodexThreadChat,
    /** What the chat's first thread is started with. */
    readonly options: CodexSessionOptions,
    /** The chat's instructions without the model line. */
    readonly instructions: string,
    private readonly line: string,
    private readonly lineModel: string | undefined,
    private readonly saved: CodexChoice | null,
  ) {}

  static async prepare(chat: CodexThreadChat, signal?: AbortSignal): Promise<CodexThreadStart> {
    const { config, placement, runtime, host } = chat
    const { settingsDir, resumeThreadId } = placement
    const saved = chosen(config, placement)
    const instructions = developerInstructions(config)
    // A chat on the default model still learns which model and effort that is
    // (the catalog names the default; no model call).
    const [catalog, availableModes] = await startupStep(signal, 'Loading Codex models', () =>
      Promise.all([
        runtime.models.recent().then(
          ({ list }) => list,
          () => [],
        ),
        collaborationModes(host),
      ]),
    )
    const lineModel = codexModel(saved?.model) ?? codexModel(config.model) ?? catalog.find((m) => m.isDefault)?.model
    const configuredDefault = process.env.BRIDGE_CODEX_DEFAULT_EFFORT?.trim()
    // Only an explicitly advertised level may override the native default for a new chat.
    const defaultEffort =
      !resumeThreadId &&
      !config.conversation &&
      !config.resumeConversationId &&
      configuredDefault &&
      runtime.models.known(lineModel)?.reasoningEfforts.includes(configuredDefault)
        ? configuredDefault
        : undefined
    const effort = saved?.effort ?? config.effort ?? defaultEffort
    const line = modelLine(lineModel, effectiveEffort(lineModel, effort, runtime.models))
    const options: CodexSessionOptions = {
      host,
      workspacePermission: config.workspacePermission ?? 'readOnly',
      availableModes,
      collaborationMode: saved?.collaborationMode,
      id: chat.id,
      cwd: settingsDir,
      model: codexModel(saved?.model) ?? codexModel(config.model),
      effort: codexEffort(effort, runtime.models.known(lineModel)?.reasoningEfforts),
      threadConfig: chat.threadConfig,
      developerInstructions: joined(instructions, line),
      elicit: chat.elicit,
    }
    return new CodexThreadStart(chat, options, instructions, line, lineModel, saved)
  }

  /** Opens the chat's first thread. `opened` hears of it at once: a failure
   *  after that must still end it. */
  async first(signal: AbortSignal | undefined, opened: (agent: CodexAgentSession) => void): Promise<OpenedThread> {
    const { config, placement, runtime, projectsDir } = this.chat
    const { settingsDir, resumeThreadId } = placement
    let { resumeNotFound } = placement
    let freshThread = false
    let agent: CodexAgentSession
    try {
      agent = await startupStep(
        signal,
        'Opening Codex thread',
        () => CodexAgentSession.start({ ...this.options, resumeThreadId }),
        stopLate,
      )
    } catch (error) {
      signal?.throwIfAborted()
      // The transcript survived but codex no longer has the thread's rollout:
      // only codex's own "no rollout found" says so. Any other failure (a
      // thread another Codex process writes, sign-in, a transient app-server
      // error) is reported, never replaced by a fresh thread.
      if (!resumeThreadId || !(error instanceof JsonRpcError) || !isThreadNotFound(error.message)) {
        throw new Error(describeCodexError(classifyCodexError((error as Error).message)), { cause: error })
      }
      // A chat that never ran a turn has no rollout (codex writes it with the
      // first turn): nothing is lost, so it continues on a fresh thread with
      // the model and effort chosen in it, instead of "Conversation not found".
      const empty = !transcriptHasTurns(codexTranscriptPath(settingsDir, resumeThreadId, projectsDir))
      if (config.noSpawnOnNotFound && !empty) throw new ResumeNotFoundError()
      warnLog('codex resume: thread not found — starting a fresh thread', {
        threadId: resumeThreadId,
        emptyChat: empty,
      })
      if (empty) freshThread = true
      else resumeNotFound = true
      agent = await startupStep(signal, 'Starting Codex thread', () => CodexAgentSession.start(this.options), stopLate)
      // The choice moves with the chat to its new thread.
      const fresh = agent.conversationId()
      if (this.saved && fresh) writeCodexChoice(settingsDir, fresh, this.saved)
    }
    opened(agent)
    signal?.throwIfAborted()
    const threadId = agent.conversationId()!
    const transcript = codexTranscriptPath(settingsDir, threadId, projectsDir)
    const resumed = Boolean(resumeThreadId) && !resumeNotFound && !freshThread
    // A chat that chose no effort runs on ONE level that the selector shows, the model line names and every
    // turn/start sends: the engine's for the thread, else the model's catalog default (a real app-server can
    // answer `reasoningEffort: null`, REAL-121). With neither, no level is sent and the chat shows none.
    const effort = effectiveEffort(agent.model ?? this.lineModel, agent.reasoningEffort, runtime.models)
    agent.setEffort(effort)
    // A new thread's initial context holds the instructions and the start line,
    // as does that of a thread which has not run a turn yet (one Bridge wrote
    // the conversation into, pty/codex-continuation.ts): codex builds it with the
    // first turn. A resumed one keeps what its record says it was given.
    if (!resumed || !transcriptHasTurns(transcript))
      writeCodexChoice(settingsDir, threadId, {
        ...loadCodexChoice(settingsDir, threadId),
        // What the chat was started with is a choice of it as well: a chat that is not running shows it.
        ...(this.options.model ? { model: this.options.model } : {}),
        ...(this.options.effort && effort ? { effort } : {}),
        context: startedContext(this.instructions, this.line),
      })
    return { agent, transcript, effort, resumed, resumeNotFound, freshThread }
  }

  /** Same thread, same MCP endpoint and Bearer, on whichever app-server the
   *  runtime has now (a crashed one is restarted within its restart limits). */
  async reopen(session: PtySession, threadId: string, model: string | null, on?: CodexHost) {
    return CodexAgentSession.start({
      ...(await this.current(session, on)),
      collaborationMode: loadCodexChoice(session.settingsDir, threadId)?.collaborationMode,
      resumeThreadId: threadId,
      model: model ?? undefined,
    })
  }

  /** A new thread gets the chat's instructions and model line as they are now
   *  and keeps its collaboration mode; a resumed one keeps what it was given
   *  (the next turn brings what changed, nextTurnContext). */
  async open(session: PtySession, threadId: string | undefined, model: string | null, now: CodexAgentSession) {
    const { settingsDir, effort } = session
    const options = await this.current(session)
    const instructions = developerInstructions(session.launchConfig ?? this.chat.config)
    const picked = codexModel(model) ?? this.options.model
    const lineModel = picked ?? this.lineModel
    const line = modelLine(lineModel, effectiveEffort(lineModel, effort, this.chat.runtime.models))
    const collaborationMode = threadId
      ? loadCodexChoice(settingsDir, threadId)?.collaborationMode
      : now.collaboration.selected
    const next = await CodexAgentSession.start({
      ...options,
      collaborationMode,
      resumeThreadId: threadId,
      model: picked,
      developerInstructions: joined(instructions, line),
    })
    const id = next.conversationId()
    if (!threadId && id)
      writeCodexChoice(settingsDir, id, {
        ...(picked ? { model: picked } : {}),
        ...(effort ? { effort } : {}),
        ...(collaborationMode ? { collaborationMode } : {}),
        context: startedContext(instructions, line),
      })
    return next
  }

  /** The start options with what changed in the chat since. */
  private async current(session: PtySession, on?: CodexHost): Promise<CodexSessionOptions> {
    const host = on ?? (await this.chat.runtime.host())
    return {
      ...this.options,
      host,
      workspacePermission: session.launchConfig?.workspacePermission ?? this.options.workspacePermission,
      availableModes: await collaborationModes(host),
      effort: session.effort ?? undefined,
    }
  }
}

/** A resumed thread continues on the model and effort last chosen in it —
 *  unless an engine switch brings the chat back to it on a model and effort
 *  picked now (config.segmentStart): that choice wins and is kept. */
function chosen(config: SessionConfig, { settingsDir, resumeThreadId }: CodexPlacement): CodexChoice | null {
  const stored = resumeThreadId ? loadCodexChoice(settingsDir, resumeThreadId) : null
  const model = codexModel(config.model)
  const switched = config.segmentStart?.resume
    ? { ...(model ? { model } : {}), ...(config.effort ? { effort: config.effort } : {}) }
    : {}
  if (!Object.keys(switched).length) return stored
  const saved = { ...stored, ...switched }
  if (resumeThreadId) writeCodexChoice(settingsDir, resumeThreadId, saved)
  return saved
}
