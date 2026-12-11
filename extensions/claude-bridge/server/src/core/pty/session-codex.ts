import { publishSubmission, submissionOriginal } from './submission-receipts'
import { NavigationStore } from '../codex/navigation-store'
import { CodexNavigation } from '../codex/navigation'
import { CodexNavigationProjection } from './codex-navigation-projection'
// ============================================================================
// A Bridge session whose agent is a codex thread instead of a Claude CLI PTY.
//
// The session is an ordinary PtySession record, so everything keyed on it
// keeps working unchanged: the per-session MCP endpoint and its Bearer (the
// real mcp-http-handler and its permission pipeline), the client WS binding,
// detach/reattach, admission, teardown and the session tree. What differs:
//   - `pty` is a VirtualPty: kill() stops the thread, Ctrl+C interrupts it;
//   - `agentInput` takes submitted text (session-io delegates to it);
//   - the transcript is Bridge's normalized projection (engine: "codex"),
//     appended to <projects>/<slug(settingsDir)>/<threadId>.jsonl, where the
//     shared JsonlWatcher tails, replays and pages it like a CLI transcript.
// codex's own rollout (CODEX_HOME) stays the source of truth for resume.
// ============================================================================

import { createHash, randomUUID } from 'crypto'
import fs from 'fs'
import path from 'path'
import type { WebSocket as WS } from 'ws'
import type { AgentEvent } from '../../shared/agent-events'
import { DEFAULT_WORKSPACE_PERMISSION, type ChatPermissionPolicy } from '../../shared/permission-policy'
import { config as bridgeConfig } from '../config'
import { CodexAgentSession, type TurnContext } from '../codex/codex-session'
import type { CodexHost } from '../codex/codex-host'
import { collaborationModes, isCollaborationMode, type CollaborationMode } from '../codex/collaboration-modes'
import { SESSION_CONTEXT_OPEN } from '../codex/normalize'
import {
  describeCodexErrorOnHost,
  classifyCodexError,
  describeCodexError,
  isThreadNotFound,
  loginRequired,
} from '../codex/codex-errors'
import { codexUnavailableReason, type CodexRuntime } from '../codex/codex-runtime'
import { codexLimitView, type EngineRateLimits } from '../../shared/engine-rate-limits'
import { bridgeMcpThreadConfig, mergeTables } from '../codex/config-toml'
import { codexAgentRoles } from '../codex/agent-roles'
import { continueHookNotices, queueConfigurationNotice } from '../hooks/hook-notices'
import { JsonRpcError } from '../codex/jsonrpc'
import { CodexConsoleRenderer, consoleBanner } from '../codex/console-render'
import { recentConsoleMessages } from '../codex/console-history'
import { unifiedLogPath } from '../conversation/conversation'
import { CodexTranscriptProjector, codexContextFact, type CodexTranscriptEntry } from '../codex/transcript'
import { CodexSubagentTranscripts } from '../codex/subagent-transcripts'
import { restoreSubagentHistory } from '../codex/subagent-history'
import { hasRemoteImages, InOrder, inlineRemoteImages } from '../codex/codex-media'
import { VirtualPty } from '../codex/virtual-pty'
import { eventBus } from '../events/bus'
import { providerErrorType, recordApiError } from '../stats/api-errors'
import { ENGINE_CONTEXT_SUBTYPE, isEngineUsageLine, type EngineContextFact } from '../../shared/engine-accounting'
import { debugLog, warnLog } from '../logging'
import { noteAppended } from '../engine/transcript-digest'
import { lifecycleLog } from '../logging/lifecycle'
import { projectsDir as cliProjectsDir, transcriptPathOf } from '../conversation/native-paths'
import { holdMcpEndpoint, mcpIdentity } from './mcp-tasks'
import { ResumeNotFoundError } from './session-resume-not-found'
import { attachOutputDebounce, publishSessionTitle, sendToClient } from './session-io'
import { deriveSessionTitleAsync, parseRenameCommand } from './session-rename'
import { attachSessionJsonlWatcher } from './session-jsonl-wiring'
import { declareConversationIdentity } from './session-conversation-identity'
import { askPlanApproval } from './plan-approval'
import { askInChat } from './chat-elicitation'
import { CodexHeldSubmissions, type HeldSubmission } from './codex-held-submissions'
import { CODEX_CHAT_COMMANDS } from '../../shared/codex-chat-commands'
import { costCommand, mcpCommand, reviewCommand, skillsCommand, type CommandTarget } from '../codex/app-server-commands'
import { codexModelCommand } from './codex-model-command'
import { copyChoiceRecord, copyThreadTranscript } from './codex-thread-branch'
import { describeSessionHooks } from '../hooks/session-hooks-list'
import type { SessionUsage, SessionUsageWindow } from './session-statusline'
import { engineContextUsage } from './session-statusline-snapshot'
import { sessionInstructions } from './session-instructions'
import { HOOK_SYNC_ERROR, refreshCodexToolHooks } from '../hooks/codex-tool-hooks'
import { runObservedLifecycle, runPromptSubmit, turnEndHook } from '../hooks/bridge-lifecycle'
import { codexSubagentHooks } from '../hooks/codex-subagent-hooks'
import { withLeadingContextBlock } from '../engine/handoff'
import { clearSession as clearHooks } from '../hooks/registry'
import type { PtySession, SessionConfig } from '../types/pty'

export interface CodexSessionDeps {
  runtime: CodexRuntime
  /** Registers the session (sessions map + admission release). */
  register(session: PtySession): void
  /** Same finalizer the PTY exit handler of a Claude session calls. */
  finalizeExit(sessionId: string, exitCode: number): void
  recordCompactLink(oldId: string, newId: string): void
  /** Where Claude-compatible transcripts live (tests point it at a temp dir). */
  projectsDir?: string
  /** A running turn with no codex event (and no tool running) for this long is
   *  reported as stalled. Default BRIDGE_CODEX_STALL_MS or 5 min. */
  stallMs?: number
}

const DEFAULT_STALL_MS = 5 * 60_000
const DEAD_NOTICE_GRACE_MS = 1_500

export interface CodexBindingHooks {
  /** Resume the thread on `host`, by default the runtime's current app-server. */
  reopen(threadId: string, model: string | null, host?: CodexHost): Promise<CodexAgentSession>
  /** Another thread for this chat (/clear: a new one; /resume: one of its own),
   *  on the runtime's current app-server, with the chat's current context. */
  open?(threadId: string | undefined, model: string | null): Promise<CodexAgentSession>
  /** The thread cannot continue: end the Bridge session with this code. */
  onDead(code: number): void
  /** Bridge Console text (the virtual PTY's output). */
  console?(data: string): void
  stallMs?: number
  /** The chat's session instructions without the model line (developerInstructions). */
  instructions?: string
}

export interface CodexPlacement {
  settingsDir: string
  /** Thread to resume (the conversation id the client holds). */
  resumeThreadId?: string
  resumeNotFound: boolean
}

const REASONING_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'])
const STREAM_THROTTLE_MS = 100

export function projectsDir(deps?: { projectsDir?: string }): string {
  return deps?.projectsDir ?? cliProjectsDir()
}

export function codexTranscriptPath(settingsDir: string, threadId: string, dir = projectsDir()): string {
  return transcriptPathOf(settingsDir, threadId, dir)
}

export { transcriptEngine } from './transcript-engine'

/** Last entry of the transcript's parent chain; usage lines hang off it. */
function lastUuid(file: string): string | null {
  try {
    const lines = fs.readFileSync(file, 'utf8').trimEnd().split('\n')
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const entry = JSON.parse(lines[i]!) as { uuid?: unknown; type?: unknown; subtype?: unknown; engine?: unknown }
        // Bookkeeping lines hang off the chain; they are never its parent.
        if (
          isEngineUsageLine(entry) ||
          entry.subtype === ENGINE_CONTEXT_SUBTYPE ||
          entry.subtype === 'codex_turn_request'
        )
          continue
        const uuid = entry.uuid
        if (typeof uuid === 'string') return uuid
      } catch {
        /* torn line */
      }
    }
  } catch {
    /* no file yet */
  }
  return null
}

/** The model and effort chosen in a codex chat. codex records them in its
 *  rollout only with the next turn, so a choice made without a turn would be
 *  lost when the app-server or Bridge restarts; Bridge keeps it next to the
 *  session settings, per thread, and resumes the thread with it. */
export interface CodexChoice {
  collaborationMode?: CollaborationMode
  model?: string
  /** Bridge effort level (the selector's value). */
  effort?: string
  /** Hashes of the session instructions and the model line the thread's
   *  context holds (see sessionContextFor). */
  context?: { prompt: string; model: string }
}

/** The thread's saved choices; every thread Bridge starts has one (its own record). */
export function choiceFile(settingsDir: string, threadId: string): string {
  return path.join(settingsDir, `codex-choice-${threadId.replace(/[^\w.-]/g, '_')}.json`)
}

export function loadCodexChoice(settingsDir: string, threadId: string): CodexChoice | null {
  try {
    const raw = JSON.parse(fs.readFileSync(choiceFile(settingsDir, threadId), 'utf8')) as Record<string, unknown>
    return {
      ...(isCollaborationMode(raw.collaborationMode) ? { collaborationMode: raw.collaborationMode } : {}),
      ...(typeof raw.model === 'string' && raw.model ? { model: raw.model } : {}),
      ...(typeof raw.effort === 'string' && raw.effort
        ? { effort: raw.effort === 'max' && raw.nativeEffort !== true ? 'xhigh' : raw.effort }
        : {}),
      ...(isContextRecord(raw.context) ? { context: raw.context } : {}),
    }
  } catch {
    return null
  }
}

/** Records a model or effort change of a codex chat (merged with earlier ones). */
export function saveCodexChoice(session: PtySession, change: CodexChoice): void {
  const threadId = codexBindings.get(session)?.agent.conversationId()
  if (!threadId) return
  writeCodexChoice(session.settingsDir, threadId, { ...loadCodexChoice(session.settingsDir, threadId), ...change })
}

function writeCodexChoice(settingsDir: string, threadId: string, choice: CodexChoice): void {
  try {
    fs.mkdirSync(settingsDir, { recursive: true })
    fs.writeFileSync(
      choiceFile(settingsDir, threadId),
      JSON.stringify({ ...choice, ...(choice.effort === 'max' ? { nativeEffort: true } : {}) }),
      { mode: 0o600 },
    )
  } catch (error) {
    warnLog('codex choice not saved', { threadId, error: String(error) })
  }
}

function isContextRecord(value: unknown): value is { prompt: string; model: string } {
  const v = value as { prompt?: unknown; model?: unknown } | null
  return Boolean(v) && typeof v?.prompt === 'string' && typeof v?.model === 'string'
}

const contextHash = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 32)

/** The line that tells the model its exact id and effort: codex models know
 *  their family, not the identifier the chat runs ("Codex based on GPT-6"). */
export function modelLine(model: string | null | undefined, effort: string | null | undefined): string {
  if (!model) return ''
  const level = effort
  return [
    '## Model',
    `This chat runs on the model \`${model}\`${level ? ` with reasoning effort \`${level}\`` : ''}.`,
    level
      ? 'These are the settings Bridge requested at this point in the conversation. A later Bridge model line updates them for subsequent turns.'
      : 'When asked which model you are, answer with this exact identifier.',
  ].join('\n')
}

/** The effort a turn of `model` runs with: the one chosen in the chat, else
 *  the model's own default from the codex catalog. A chat that never picked
 *  one still runs on a definite level, and the model line must name it. */
export function effectiveEffort(
  model: string | null | undefined,
  effort: string | null | undefined,
  catalog: {
    knownModel(
      model: string | null | undefined,
    ): { defaultReasoningEffort: string | null; reasoningEfforts: string[] } | undefined
  },
): string | undefined {
  const entry = catalog.knownModel(model)
  return (
    codexEffort(effort, entry?.reasoningEfforts) ?? codexEffort(entry?.defaultReasoningEffort, entry?.reasoningEfforts)
  )
}

/** The context record of what a thread was given at thread/start. */
export function startedContext(instructions: string, line: string): { prompt: string; model: string } {
  return { prompt: contextHash(instructions), model: contextHash(line) }
}

/**
 * What the thread's next turn must carry so the model works with the chat's
 * current instructions, model and effort; null when its context has them.
 *
 * codex puts developerInstructions into the model context only with a
 * thread's initial context: thread/resume of a thread that already ran a turn
 * stores them in its config and the model never sees them, so a prompt saved
 * after the first turn, or the model line after a switch, would not arrive.
 * The changed part is sent once in front of the next message: the whole
 * instructions when they changed, else the model line alone.
 */
export function sessionContextFor(
  seen: { prompt: string; model: string } | undefined,
  instructions: string,
  line: string,
): { text: string; record: { prompt: string; model: string } } | null {
  const record = startedContext(instructions, line)
  const promptChanged = seen?.prompt !== record.prompt
  if (!promptChanged && seen?.model === record.model) return null
  const parts = (promptChanged ? [instructions, line] : [line]).filter(Boolean)
  if (!parts.length) return null
  const text = [
    SESSION_CONTEXT_OPEN,
    'Bridge session context: it replaces the earlier session instructions and model line of this chat.',
    '',
    parts.join('\n\n'),
    '</bridge_session_context>',
  ].join('\n')
  return { text, record }
}

/** Whether a codex chat's Bridge transcript holds a user or assistant entry,
 *  i.e. whether codex ever ran a turn (and wrote a rollout) for it. */
export function transcriptHasTurns(file: string): boolean {
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return false
  }
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const type = (JSON.parse(line) as { type?: unknown }).type
      if (type === 'user' || type === 'assistant') return true
    } catch {
      return true // unreadable content: never treat it as an empty chat
    }
  }
  return false
}

/** Claude model ids from the shared selector never reach codex. */
export function codexModel(model: string | null | undefined): string | undefined {
  return model && !/^claude/i.test(model) ? model : undefined
}

/** ChatGPT plan windows (`account/rateLimits/read`, account-wide bucket) as a
 *  `session:usage` snapshot tagged `engine: 'codex'`. 5-hour and weekly
 *  windows take the ids the Claude status line uses, so the row labels them
 *  alike. The context fields are codex's own count from its last token report
 *  (codexContextFact), as every engine's snapshot carries it; none yet: unknown. */
export function codexPlanUsage(
  limits: EngineRateLimits | null,
  model: string | null,
  effort: string | null,
  context: { fact: EngineContextFact; at: string } | null = null,
): SessionUsage {
  const account = limits
    ? (limits.buckets.find((b) => b.id === 'codex') ??
      (limits.buckets.length === 1 && limits.buckets[0]?.id === null ? limits.buckets[0] : undefined))
    : undefined
  const view = limits ? codexLimitView({ ...limits, buckets: account ? [account] : [] }) : null
  const windows: SessionUsageWindow[] = view
    ? view.windows.map((window) => ({
        id: window.chatId,
        label: window.label,
        scope: window.scope,
        percent: window.usedPercent,
        resetsAt: window.resetsAt,
      }))
    : []
  const limitsAt = limits ? new Date(limits.readAt).toISOString() : null
  const observed = [limitsAt, context?.at].filter((at): at is string => !!at).sort()
  return {
    windows,
    ...engineContextUsage(context?.fact ?? null),
    autoCompactAt: null,
    model,
    effort,
    // The newest of what it reports: a context count after the limits read.
    observedAt: observed.at(-1) ?? new Date().toISOString(),
    limitsObservedAt: limitsAt,
    ...(view ? { plan: view.plan } : {}),
    engine: 'codex',
  }
}

/** What codex's own TUI sends in Default mode when its plan is approved
 *  (codex-rs tui chatwidget/plan_implementation.rs). */
export const PLAN_IMPLEMENTATION_MESSAGE = 'Implement the plan.'

type CodexCommandRun = (
  binding: CodexSessionBinding,
  args: string,
  submissionId: string | undefined,
) => Promise<string | void>

/** What each declared ChatGPT chat command does (CODEX_CHAT_COMMANDS names
 *  them; a returned text is the command's answer in the chat). */
const CODEX_COMMAND_RUNS: Readonly<Record<string, CodexCommandRun>> = {
  model: (binding, args) => binding.modelCommand(args),
  compact: (binding) => binding.compactCommand(),
  rename: (binding, args) => binding.renameCommand(`/rename ${args}`),
  clear: (binding) => binding.clearCommand(),
  new: (binding) => binding.clearCommand(),
  resume: (binding, args) => binding.resumeCommand(args),
  plan: (binding, args, id) => binding.planCommand(args, id),
  review: (binding, args) => reviewCommand(binding.commandTarget(), args),
  mcp: (binding) => mcpCommand(binding.commandTarget()),
  skills: (binding) => skillsCommand(binding.commandTarget()),
  cost: (binding) => costCommand(binding.commandTarget()),
  branch: (binding) => binding.branchCommand(),
  hooks: (binding) => Promise.resolve(binding.hooksCommand()),
  // Bridge runs codex with these features off (config-toml.ts
  // CODEX_DISABLED_FEATURES): the command says so instead of reaching the model.
  goal: () => Promise.resolve('/goal is not available in ChatGPT chats: Bridge runs codex with goals turned off.'),
  memory: () =>
    Promise.resolve(
      "/memory is not available in ChatGPT chats: Bridge runs codex with memories turned off. The chat's standing instructions are the project's AGENTS.md or CLAUDE.md and the Base Prompt.",
    ),
  plugin: () =>
    Promise.resolve(
      "/plugin is not available in ChatGPT chats: Bridge runs codex with its plugins turned off. Bridge's plugins (Customize → Plugins) apply to this chat.",
    ),
}

/** Declared commands without a run, or runs without a declaration (tests). */
export function undeclaredCodexCommands(): { declared: string[]; runs: string[] } {
  // Bridge's prompt commands are messages to the model (user-components.ts);
  // Bridge answers /help (the driver's session menu, codex-launch.ts) and
  // /status (session-io.ts showStatus) before a chat command runs.
  const declared = CODEX_CHAT_COMMANDS.filter(
    (command) => !command.prompt && command.name !== '/help' && command.name !== '/status',
  ).map((command) => command.name.slice(1))
  return {
    declared: declared.filter((name) => !CODEX_COMMAND_RUNS[name]),
    runs: Object.keys(CODEX_COMMAND_RUNS).filter((name) => !declared.includes(name)),
  }
}

/** A declared chat command with its arguments, or null for a message. */
export function codexChatCommand(text: string): { run: CodexCommandRun; args: string } | null {
  const match = /^\s*\/([\w-]+)(?:\s+([\s\S]*))?$/.exec(text)
  const run = match && Object.hasOwn(CODEX_COMMAND_RUNS, match[1]!) ? CODEX_COMMAND_RUNS[match[1]!] : undefined
  return run ? { run, args: match![2] ?? '' } : null
}

/** The first thing the user asked in a projected transcript (for /resume). */
function firstPrompt(file: string): string {
  const fd = fs.openSync(file, 'r')
  try {
    const buffer = Buffer.alloc(256 * 1024)
    const read = fs.readSync(fd, buffer, 0, buffer.length, 0)
    for (const line of buffer.subarray(0, read).toString('utf8').split('\n')) {
      try {
        const entry = JSON.parse(line) as { type?: unknown; message?: { content?: unknown } }
        if (entry.type !== 'user') continue
        const content = entry.message?.content
        const text =
          typeof content === 'string'
            ? content
            : Array.isArray(content)
              ? content
                  .map((block: { type?: unknown; text?: unknown }) =>
                    block.type === 'text' ? String(block.text ?? '') : '',
                  )
                  .join(' ')
              : ''
        const prompt = text.replace(/\s+/g, ' ').trim()
        if (prompt && !prompt.startsWith(SESSION_CONTEXT_OPEN))
          return prompt.length > 80 ? `${prompt.slice(0, 79)}…` : prompt
      } catch {
        /* torn or partial line */
      }
    }
  } finally {
    fs.closeSync(fd)
  }
  return ''
}

/** The pinned app-server accepts model-advertised effort strings. */
export function codexEffort(effort: unknown, supported?: readonly string[]): string | undefined {
  if (typeof effort !== 'string' || !/^[a-z0-9_-]{1,32}$/.test(effort)) return undefined
  if (supported?.length) {
    if (supported.includes(effort)) return effort
    // Older clients offered a Claude-style Max alias even on xhigh-only models.
    return effort === 'max' && supported.includes('xhigh') ? 'xhigh' : undefined
  }
  return REASONING_EFFORTS.has(effort) ? effort : undefined
}

function developerInstructions(config: SessionConfig): string {
  // Same session context every engine receives (session-instructions.ts); a
  // resumed thread that was not given the synced files gets them with its next turn.
  return sessionInstructions(config, 'codex', [
    'Bridge MCP tools access the user workspace on a remote client host. ' +
      'The Bridge tool gateway enforces the selected workspace permission policy and presents any required approval card. ' +
      'The app-server filesystem and its local writable roots do not describe the remote client filesystem. ' +
      'Use Bridge tools for workspace operations; native execution tools are disabled.',
  ])
}

export async function createCodexSession(
  ws: WS,
  userName: string,
  tokenId: string,
  config: SessionConfig,
  placement: CodexPlacement,
  deps: CodexSessionDeps,
  signal?: AbortSignal,
): Promise<PtySession> {
  if (config.hookSyncFailed) throw new Error(HOOK_SYNC_ERROR)
  const sessionId = randomUUID()
  // The joining engine's start set waits with the chat's held summary.
  if (config.replaces) continueHookNotices(sessionId, config.replaces.id)
  const mcpToken = randomUUID()
  const { settingsDir } = placement
  let resumeNotFound = placement.resumeNotFound
  fs.mkdirSync(settingsDir, { recursive: true })
  const mcpEndpoint = await mcpIdentity(tokenId, settingsDir)
  signal?.throwIfAborted()

  // A server without a working codex refuses the chat with the reason instead
  // of a raw spawn error (the selector already shows the group as unavailable).
  const availability = await deps.runtime.availability()
  if (!availability.available) throw new Error(`ChatGPT is unavailable: ${availability.reason}`)
  const host = await deps.runtime.host().catch((error: unknown) => {
    throw new Error(`ChatGPT is unavailable: ${codexUnavailableReason(error)}`, { cause: error })
  })
  signal?.throwIfAborted()
  const threadConfig = mergeTables(
    bridgeMcpThreadConfig({
      url: `http://127.0.0.1:${bridgeConfig.port}/mcp/${mcpEndpoint.id}`,
      token: mcpEndpoint.token,
    }),
    // The user's agents, as roles of the thread's subagents (agent-roles.ts).
    codexAgentRoles({ bearerHash: config.bearerHash, cwd: config.cwd || '', settingsDir }, (source, error) =>
      queueConfigurationNotice({ id: sessionId }, source, error),
    ),
  )
  // A resumed thread continues on the model and effort last chosen in it —
  // unless an engine switch brings the chat back to it on a model and effort
  // picked now (config.segmentStart): that choice wins and is kept.
  const stored = placement.resumeThreadId ? loadCodexChoice(settingsDir, placement.resumeThreadId) : null
  const switched = config.segmentStart?.resume
    ? {
        ...(codexModel(config.model) ? { model: codexModel(config.model) } : {}),
        ...(config.effort ? { effort: config.effort } : {}),
      }
    : {}
  const saved = stored || Object.keys(switched).length ? { ...stored, ...switched } : null
  if (placement.resumeThreadId && Object.keys(switched).length)
    writeCodexChoice(settingsDir, placement.resumeThreadId, saved!)
  const previousMessages =
    config.conversation && !config.deferTranscript
      ? await recentConsoleMessages(unifiedLogPath(config.conversation), null)
      : placement.resumeThreadId
        ? await recentConsoleMessages(
            codexTranscriptPath(settingsDir, placement.resumeThreadId, projectsDir(deps)),
            placement.resumeThreadId,
          )
        : ''
  const instructions = developerInstructions(config)
  // A chat on the default model still learns which model and effort that is
  // (the catalog names the default; no model call).
  const [catalog, availableModes] = await Promise.all([
    deps.runtime.recentModels().catch(() => []),
    collaborationModes(host),
  ])
  const lineModel = codexModel(saved?.model) ?? codexModel(config.model) ?? catalog.find((m) => m.isDefault)?.model
  const configuredDefault = process.env.BRIDGE_CODEX_DEFAULT_EFFORT?.trim()
  // Only an explicitly advertised level may override the native default for a new chat.
  const defaultEffort =
    !placement.resumeThreadId &&
    !config.conversation &&
    !config.resumeConversationId &&
    configuredDefault &&
    deps.runtime.knownModel(lineModel)?.reasoningEfforts.includes(configuredDefault)
      ? configuredDefault
      : undefined
  const effort = saved?.effort ?? config.effort ?? defaultEffort
  const startLine = modelLine(lineModel, effectiveEffort(lineModel, effort, deps.runtime))
  const startOptions = {
    host,
    workspacePermission: config.workspacePermission ?? DEFAULT_WORKSPACE_PERMISSION,
    availableModes,
    collaborationMode: saved?.collaborationMode,
    id: sessionId,
    cwd: settingsDir,
    model: codexModel(saved?.model) ?? codexModel(config.model),
    effort: codexEffort(effort, deps.runtime.knownModel(lineModel)?.reasoningEfforts),
    threadConfig,
    developerInstructions: [instructions, startLine].filter(Boolean).join('\n\n'),
    // An MCP server's question goes on the chat's card, as Bridge's own does.
    elicit: (question: { message: string; requestedSchema?: Record<string, unknown> }, signal: AbortSignal) =>
      askInChat(session, { toolName: 'elicitation', ...question }, signal, {
        notificationType: 'elicitation_dialog',
        message: question.message,
      }),
  }
  // The binding is created below; the virtual PTY always drives its current
  // agent, which changes when the thread is resumed on a restarted app-server.
  let binding: CodexSessionBinding
  const vpty = new VirtualPty(
    {
      interrupt: () => void binding.agent.interrupt().catch(() => undefined),
      stop: async () => {
        await binding.stop('session destroyed')
        return 0
      },
    },
    config.cols ?? 120,
    config.rows ?? 40,
  )

  // Built before the thread: codex initializes the Bridge MCP server while it
  // creates the thread, so the endpoint must already answer (holdMcpEndpoint).
  const session: PtySession = {
    id: sessionId,
    engine: 'codex',
    pty: vpty.asPty(),
    ws,
    userName,
    tokenId,
    settingsDir,
    cwd: config.cwd || '',
    state: 'running',
    createdAt: new Date(),
    lastActivityAt: new Date(),
    mcpCallCount: 0,
    inputCount: 0,
    userMessages: 0,
    assistantMessages: 0,
    contextTokens: 0,
    totalTokens: 0,
    mcpLog: [],
    mcpInitialized: false,
    mcpLastError: null,
    mcpToken,
    mcpEndpoint,
    outputBuffer: [],
    outputBufferBytes: 0,
    lastResizeAt: Date.now(),
    consoleShrunk: false,
    host: config.host,
    registeredTools: config.carryRegistrations?.registeredTools ?? [],
    registeredResources: config.carryRegistrations?.registeredResources ?? [],
    registeredResourceTemplates: config.carryRegistrations?.registeredResourceTemplates ?? [],
    registeredPrompts: config.carryRegistrations?.registeredPrompts ?? [],
    cliConversationId: null,
    isSubAgent: config.isSubAgent || false,
    parentSessionId: config.parentSessionId || null,
    childSessions: [],
    pendingElicitations: new Map(),
    sessionTitle: null,
    isRestarting: false,
    effort: startOptions.effort ?? null,
    model: startOptions.model ?? null,
    bearerHash: config.bearerHash,
    streamProtocol: config.protocolVersion ?? 0,
    resumeNotFound,
    // The chat's launch context (standing instructions and the rest) travels
    // with the chat to the next engine on a switch, as for a Claude session.
    launchConfig: { ...config, carryRegistrations: undefined },
    ...(config.conversation ? { conversation: config.conversation } : {}),
  }
  await refreshCodexToolHooks(session, signal)
  const releaseEndpoint = holdMcpEndpoint(session)
  let agent: CodexAgentSession
  let freshThread = false
  try {
    try {
      agent = await CodexAgentSession.start({ ...startOptions, resumeThreadId: placement.resumeThreadId })
    } catch (error) {
      // The transcript survived but codex no longer has the thread's rollout:
      // only codex's own "no rollout found" says so. Any other failure (a
      // thread another Codex process writes, sign-in, a transient app-server
      // error) is reported, never replaced by a fresh thread.
      if (!placement.resumeThreadId || !(error instanceof JsonRpcError) || !isThreadNotFound(error.message)) {
        throw new Error(describeCodexError(classifyCodexError((error as Error).message)), { cause: error })
      }
      // A chat that never ran a turn has no rollout (codex writes it with the
      // first turn): nothing is lost, so it continues on a fresh thread with
      // the model and effort chosen in it, instead of "Conversation not found".
      const empty = !transcriptHasTurns(codexTranscriptPath(settingsDir, placement.resumeThreadId, projectsDir(deps)))
      if (config.noSpawnOnNotFound && !empty) throw new ResumeNotFoundError()
      warnLog('codex resume: thread not found — starting a fresh thread', {
        threadId: placement.resumeThreadId,
        emptyChat: empty,
      })
      if (empty) freshThread = true
      else resumeNotFound = true
      agent = await CodexAgentSession.start(startOptions)
      // The choice moves with the chat to its new thread.
      const fresh = agent.conversationId()
      if (saved && fresh) writeCodexChoice(settingsDir, fresh, saved)
    }
    if (signal?.aborted) {
      await agent.stop('startup_aborted')
      signal.throwIfAborted()
    }
  } catch (error) {
    releaseEndpoint()
    clearHooks(session.id)
    throw error
  }
  const threadId = agent.conversationId()!
  const transcript = codexTranscriptPath(settingsDir, threadId, projectsDir(deps))
  const resumed = Boolean(placement.resumeThreadId) && !resumeNotFound && !freshThread
  session.model = agent.model
  // A chat that chose no effort runs on ONE level that the selector shows, the
  // model line names and every turn/start sends: the one the engine reports
  // for the thread, else the model's default from the catalog (a real
  // app-server can answer thread/start with `reasoningEffort: null`, and a
  // turn without effort ran on a level nobody showed, REAL-121). With neither,
  // no level is sent and the chat shows none.
  const resolved = effectiveEffort(agent.model ?? lineModel, agent.reasoningEffort, deps.runtime)
  agent.setEffort(resolved)
  session.effort = resolved ?? null
  session.cliConversationId = resumed ? threadId : null
  // A new thread's initial context holds the instructions and the start line,
  // as does that of a thread which has not run a turn yet (one Bridge wrote
  // the conversation into, pty/codex-continuation.ts): codex builds it with the
  // first turn. A resumed one keeps what its record says it was given.
  if (!resumed || !transcriptHasTurns(transcript)) {
    const choice = loadCodexChoice(settingsDir, threadId)
    writeCodexChoice(settingsDir, threadId, {
      ...choice,
      ...(defaultEffort && resolved ? { effort: resolved } : {}),
      context: startedContext(instructions, startLine),
    })
  }
  session.resumeNotFound = resumeNotFound
  if (freshThread) session.resumedOnFreshThread = true
  binding = new CodexSessionBinding(session, agent, deps.runtime, transcript, config.cwd, {
    // Same thread, same MCP endpoint and Bearer, on whichever app-server the
    // runtime has now (a crashed one is restarted within its restart limits).
    reopen: async (threadId, model, on) => {
      const host = on ?? (await deps.runtime.host())
      return CodexAgentSession.start({
        ...startOptions,
        host,
        workspacePermission: session.launchConfig?.workspacePermission ?? startOptions.workspacePermission,
        availableModes: await collaborationModes(host),
        collaborationMode: loadCodexChoice(settingsDir, threadId)?.collaborationMode,
        resumeThreadId: threadId,
        model: model ?? undefined,
        effort: session.effort ?? undefined,
      })
    },
    // A new thread gets the chat's instructions and model line as they are now
    // and keeps its collaboration mode; a resumed one keeps what it was given
    // (the next turn brings what changed, turnContext).
    open: async (threadId, model) => {
      const host = await deps.runtime.host()
      const instructionsNow = developerInstructions(session.launchConfig ?? config)
      const picked = codexModel(model ?? undefined) ?? startOptions.model
      const line = modelLine(picked ?? lineModel, effectiveEffort(picked ?? lineModel, session.effort, deps.runtime))
      const collaborationMode = threadId
        ? loadCodexChoice(settingsDir, threadId)?.collaborationMode
        : binding.agent.collaboration.selected
      const next = await CodexAgentSession.start({
        ...startOptions,
        host,
        workspacePermission: session.launchConfig?.workspacePermission ?? startOptions.workspacePermission,
        availableModes: await collaborationModes(host),
        collaborationMode,
        resumeThreadId: threadId,
        model: picked,
        effort: session.effort ?? undefined,
        developerInstructions: [instructionsNow, line].filter(Boolean).join('\n\n'),
      })
      const id = next.conversationId()
      if (!threadId && id)
        writeCodexChoice(settingsDir, id, {
          ...(picked ? { model: picked } : {}),
          ...(session.effort ? { effort: session.effort } : {}),
          ...(collaborationMode ? { collaborationMode } : {}),
          context: startedContext(instructionsNow, line),
        })
      return next
    },
    onDead: (code) => vpty.markExited(code),
    console: (data) => vpty.emit(data),
    stallMs: deps.stallMs,
    instructions,
  })
  session.agentInput = binding
  codexBindings.set(session, binding)

  deps.register(session)
  releaseEndpoint()
  // The thread is live: Bridge saw the start the CLI cannot report to hooks.
  void runObservedLifecycle(session, { event: 'SessionStart', source: resumed ? 'resume' : 'startup' })
  // Bridge Console: the thread's live log through the virtual PTY, buffered
  // for reattach like CLI output. The banner is the console's first frame.
  attachOutputDebounce(session)
  vpty.emit(consoleBanner({ threadId, model: session.model, resumed, cwd: config.cwd || undefined }))
  if (
    previousMessages &&
    shouldEmitInitialConsoleHistory({
      hasConversation: Boolean(config.conversation),
      deferTranscript: Boolean(config.deferTranscript),
      resumedSameThread: Boolean(resumed && threadId === placement.resumeThreadId),
    })
  )
    vpty.emit(previousMessages)

  // A resumed transcript exists already (epoch 0 finds it); a fresh one
  // appears with the first projected entry.
  attachSessionJsonlWatcher(session, config, resumed ? 0 : Date.now(), {
    recordCompactLink: deps.recordCompactLink,
    engine: 'codex',
    fixedTranscript: transcript,
  })
  // On an engine switch (`deferTranscript`), the unified log is committed just
  // before `attachTranscript` runs; replay transferred turns into the console.
  if (config.conversation && config.deferTranscript && session.attachTranscript) {
    const attach = session.attachTranscript
    const convRef = config.conversation
    session.attachTranscript = () => {
      attach()
      void recentConsoleMessages(unifiedLogPath(convRef), null).then((history) => {
        if (history) vpty.emit(history)
      })
    }
  }

  vpty.onExit(({ exitCode }) => {
    lifecycleLog('pty_exit', { sessionId, exitCode, suppressed: false })
    session.state = 'exited'
    binding.dispose()
    // An engine switch ends this engine on purpose; the chat goes on.
    if (session.isRestarting) return
    deps.finalizeExit(sessionId, exitCode)
  })

  eventBus.emit('session:created', {
    sessionId,
    engine: 'codex',
    tokenId,
    userName,
    cwd: config.cwd || '',
    state: 'running' as const,
    createdAt: session.createdAt.toISOString(),
    lastActivityAt: session.lastActivityAt.toISOString(),
    mcpCallCount: 0,
    inputCount: 0,
  })
  lifecycleLog('session_create', {
    sessionId,
    isSubAgent: Boolean(session.isSubAgent),
    resumeRequested: Boolean(placement.resumeThreadId),
    resumeConversationId: placement.resumeThreadId,
    resumeNotFound,
    settingsDirFound: Boolean(placement.resumeThreadId) && !placement.resumeNotFound,
    settingsDirSource: placement.resumeThreadId ? 'found' : 'fresh',
  })
  debugLog('codex session created', { sessionId, threadId, resumed })
  return session
}

/** Whether initial Codex console history should be emitted immediately on
 *  session creation (false on `deferTranscript`, where `attachTranscript`
 *  emits the committed unified log once the switch finishes). */
export function shouldEmitInitialConsoleHistory(params: {
  hasConversation: boolean
  deferTranscript: boolean
  resumedSameThread: boolean
}): boolean {
  if (params.deferTranscript) return false
  return params.hasConversation || params.resumedSameThread
}

const codexBindings = new WeakMap<PtySession, CodexSessionBinding>()

/** The codex side of a session, for the WS verbs that are not plain input. */
export function codexBinding(session: PtySession): CodexSessionBinding | undefined {
  return codexBindings.get(session)
}

/** Event stream of one codex session → transcript file, live stream and status frames. */
export class CodexSessionBinding {
  setWorkspacePermission(mode: ChatPermissionPolicy): void {
    this.current.setWorkspacePermission(mode)
  }

  private nav!: CodexNavigation
  /** The current thread's transcript (another one after /clear or /resume). */
  private transcript: string
  private readonly projector: CodexTranscriptProjector
  private offEvents: () => void
  private current: CodexAgentSession
  private stream: { id: string; text: string; sentAt: number; timer?: NodeJS.Timeout } | undefined
  private disposed = false
  private stopping = false
  /** Set while the thread is being resumed on a restarted app-server;
   *  submissions wait for it instead of failing. */
  private recovering: Promise<void> | undefined
  // Stall detector: a running turn that emits nothing while no tool runs.
  private turnOpen = false
  private readonly openTools = new Set<string>()
  private stallTimer: NodeJS.Timeout | undefined
  private stalled = false
  private readonly stallMs: number
  private readonly console = new CodexConsoleRenderer()
  /** codex's last count of the thread's context window (its token report). */
  private context: { fact: EngineContextFact; at: string } | null = null

  constructor(
    private readonly session: PtySession,
    agent: CodexAgentSession,
    private readonly runtime: CodexRuntime,
    transcriptPath: string,
    cwd?: string,
    private readonly hooks?: CodexBindingHooks,
  ) {
    this.current = agent
    this.stallMs = hooks?.stallMs ?? (Number(process.env.BRIDGE_CODEX_STALL_MS) || DEFAULT_STALL_MS)
    this.transcript = transcriptPath
    const last = lastUuid(transcriptPath)
    this.projector = new CodexTranscriptProjector(cwd || undefined, last)
    this.bindNavigation()
    this.subagentCwd = cwd || undefined
    this.subagentTranscripts = new CodexSubagentTranscripts(() => this.transcript, this.subagentCwd)
    this.offEvents = this.follow(agent)
    // Only a thread with history can have spawned subagents before.
    if (last) this.restoreSubagents(agent)
  }

  private readonly subagentCwd: string | undefined

  /** The subagents the thread spawned in earlier runs show as finished agents,
   *  beside the transcript the thread has now (a later /clear keeps them there). */
  private restoreSubagents(agent: CodexAgentSession): void {
    const threadId = agent.conversationId()
    if (!threadId) return
    const transcript = this.transcript
    const transcripts = new CodexSubagentTranscripts(() => transcript, this.subagentCwd)
    void restoreSubagentHistory(agent.host, threadId, transcripts, agent.subagents.ids)
  }

  get transcriptPath(): string {
    return this.transcript
  }

  /** The thread's subagents write their own transcripts beside the thread's. */
  private readonly subagentTranscripts: CodexSubagentTranscripts

  /** Hears the thread and the subagents it spawned. */
  private follow(agent: CodexAgentSession): () => void {
    const transcripts = this.subagentTranscripts
    const offEvents = agent.events.subscribe((event) => this.onEvent(event))
    const hooks = codexSubagentHooks(this.session)
    const offSubagents = agent.subagents.subscribe((agentId, event, role) => {
      transcripts.write(agentId, event, role)
      hooks(agentId, event, role)
    })
    return () => {
      offEvents()
      offSubagents()
    }
  }

  /** /rewind of the current thread. */
  get navigation(): CodexNavigation {
    return this.nav
  }

  /** Navigation state lives beside the thread's transcript. */
  private bindNavigation(): void {
    const session = this.session
    const projection = new CodexNavigationProjection(session, this.transcript, (parent) => {
      this.projector.resetParent(parent)
      const threadId = this.agent.conversationId()
      if (threadId)
        writeCodexChoice(session.settingsDir, threadId, {
          ...loadCodexChoice(session.settingsDir, threadId),
          context: undefined,
        })
    })
    this.nav = new CodexNavigation(new NavigationStore(`${this.transcript}.navigation-state`), () => this.agent, {
      busy: () => this.turnOpen || this.agent.running || this.delivering > 0 || !!this.recovering,
      hold: () => projection.hold(),
      prepare: (turnId) => projection.prepare(turnId),
      apply: () => projection.apply(),
    })
  }

  /** A model change: the next turn's entries carry the new model. */
  modelChanged(model: string): void {
    this.projector.setModel(model)
  }

  /** The thread's live agent (replaced after an app-server restart). */
  get agent(): CodexAgentSession {
    return this.current
  }

  dispose(): void {
    this.disposed = true
    this.withdrawPlan()
    clearTimeout(this.stream?.timer)
    this.disarmStall()
    this.offEvents()
  }

  /** Ends the thread for good (session teardown). */
  async stop(reason: string): Promise<void> {
    this.stopping = true
    await this.recovering?.catch(() => undefined)
    await this.current.stop(reason)
  }

  // ── App-server restart ─────────────────────────────────────────────────
  // Field lesson: only a real process exit restarts anything — a completed
  // turn (or a final report) leaves the app-server and the thread as they are.

  private recover(code: number | null): void {
    if (this.recovering || this.stopping || this.disposed || !this.hooks) {
      if (!this.hooks && !this.stopping) this.markDead(code)
      return
    }
    const threadId = this.current.conversationId()
    if (!threadId) return this.markDead(code)
    this.turnOpen = false
    this.openTools.clear()
    this.disarmStall()
    this.flushStream()
    this.activity(false)
    this.appendSystem('The ChatGPT app-server stopped. Restarting it and resuming this conversation…', 'warning')
    lifecycleLog('codex_recover_start', { sessionId: this.session.id, threadId, code })
    let resumed = false
    this.recovering = (async () => {
      try {
        const next = await this.hooks!.reopen(threadId, this.current.model)
        if (this.stopping || this.disposed) {
          await next.stop('session destroyed')
          return
        }
        this.offEvents()
        this.current = next
        this.offEvents = this.follow(next)
        this.appendSystem(
          'Resumed the conversation on a restarted ChatGPT app-server. A reply that was in progress was cut off; send the message again if it is missing.',
          'warning',
        )
        lifecycleLog('codex_recover_done', { sessionId: this.session.id, threadId })
        resumed = true
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        this.appendSystem(`ChatGPT could not be restarted: ${reason}`, 'error')
        lifecycleLog('codex_recover_failed', { sessionId: this.session.id, threadId, reason })
        // Let the transcript watcher deliver the reason before the session ends.
        await new Promise((resolve) => setTimeout(resolve, DEAD_NOTICE_GRACE_MS))
        this.markDead(code)
      } finally {
        this.recovering = undefined
      }
      // A message sent during the restart waited for it (`busy`): the resumed
      // thread is free now, so it goes next — no turn end will start it.
      if (resumed) this.held.next()
    })()
  }

  /** The app-server of this thread was replaced (the sign-in changed in the
   *  Codex terminal): between turns the thread moves to the runtime's current
   *  app-server, as a restart resumes it. codex lets one process write a
   *  thread, so the old one lets go of it first; if the new one still cannot
   *  take it, the chat stays where it was and moves at a later message. */
  private leaveReplacedHost(): Promise<void> | undefined {
    if (this.recovering || this.stopping || this.disposed || !this.hooks) return this.recovering
    const old = this.current
    const threadId = old.conversationId()
    if (!threadId || !old.hostRetired || this.turnOpen || old.running) return undefined
    const oldHost = old.host
    lifecycleLog('codex_move_start', { sessionId: this.session.id, threadId, reason: old.hostRetired })
    this.recovering = (async () => {
      try {
        this.offEvents()
        await old.stop('moved to the current app-server')
        await oldHost.closeIfReplacedAndUnused().catch(() => undefined)
        let next: CodexAgentSession
        try {
          next = await this.hooks!.reopen(threadId, old.model)
        } catch (error) {
          if (!oldHost.alive) throw error
          next = await this.hooks!.reopen(threadId, old.model, oldHost)
          lifecycleLog('codex_move_deferred', { sessionId: this.session.id, threadId, reason: String(error) })
        }
        if (this.stopping || this.disposed) {
          await next.stop('session destroyed')
          return
        }
        this.current = next
        this.offEvents = this.follow(next)
        if (next.host !== oldHost) {
          this.appendSystem("Continued this conversation on the server's current ChatGPT sign-in.", 'warning')
          lifecycleLog('codex_move_done', { sessionId: this.session.id, threadId })
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        this.appendSystem(`ChatGPT could not continue on the server's current sign-in: ${reason}`, 'error')
        lifecycleLog('codex_move_failed', { sessionId: this.session.id, threadId, reason })
        await new Promise((resolve) => setTimeout(resolve, DEAD_NOTICE_GRACE_MS))
        this.markDead(null)
      } finally {
        this.recovering = undefined
      }
    })()
    return this.recovering
  }

  // ── Another thread in this chat (/clear, /resume) ──────────────────────
  // As the Claude CLI's /clear and /resume do in a running session: the chat
  // stays, the native conversation changes. The thread left keeps its rollout
  // and transcript (it can be resumed); the view follows the new transcript.

  private async replaceThread(resumeThreadId: string | undefined): Promise<void> {
    if (!this.hooks?.open) throw new Error('This chat cannot open another conversation.')
    if (this.turnOpen || this.current.running) throw new Error('Wait for the current reply to finish, or press Stop.')
    const old = this.current
    const next = await this.hooks.open(resumeThreadId, old.model)
    const threadId = next.conversationId()
    if (this.stopping || this.disposed || !threadId) {
      await next.stop('session destroyed')
      return
    }
    this.offEvents()
    this.flushStream()
    await old.stop(resumeThreadId ? 'resumed another conversation' : 'cleared')
    this.current = next
    this.offEvents = this.follow(next)
    this.context = null
    // Every thread of the chat is projected into the same directory.
    const transcript = path.join(path.dirname(this.transcript), `${threadId}.jsonl`)
    try {
      fs.mkdirSync(path.dirname(transcript), { recursive: true })
      fs.appendFileSync(transcript, '', { mode: 0o600 })
    } catch (error) {
      warnLog('codex transcript not created', { sessionId: this.session.id, error: String(error) })
    }
    this.transcript = transcript
    this.projector.resetParent(lastUuid(transcript))
    this.bindNavigation()
    if (resumeThreadId) this.restoreSubagents(next)
    this.session.model = next.model ?? this.session.model
    // The thread left must not lead a later resume to this one (no successor
    // link): the two are independent conversations, as after Claude's /clear.
    declareConversationIdentity(this.session, threadId, undefined, false)
    if (!this.session.conversation) this.session.jsonlWatcher?.followFixedTranscript?.(transcript)
    this.hooks.console?.(
      this.console.notice('info', resumeThreadId ? `Resumed conversation ${threadId}` : `New conversation ${threadId}`),
    )
    lifecycleLog('codex_thread_replaced', {
      sessionId: this.session.id,
      from: old.conversationId() ?? undefined,
      to: threadId,
      resumed: Boolean(resumeThreadId),
    })
    void runObservedLifecycle(this.session, { event: 'SessionStart', source: resumeThreadId ? 'resume' : 'clear' })
    this.pushPlanLimits()
  }

  /** The threads this chat started (Bridge keeps a choice record for each),
   *  newest first, with the first prompt of each, except the current one. */
  savedThreads(): Array<{ id: string; prompt: string; at: number }> {
    const dir = path.dirname(this.transcript)
    const current = this.agent.conversationId()
    let names: string[]
    try {
      names = fs.readdirSync(dir).filter((name) => name.endsWith('.jsonl'))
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

  private markDead(code: number | null): void {
    this.hooks?.onDead(code ?? 1)
  }

  // ── Stall detector ─────────────────────────────────────────────────────

  private armStall(): void {
    clearTimeout(this.stallTimer)
    this.stallTimer = undefined
    if (!this.turnOpen || this.openTools.size > 0 || this.disposed) return
    this.stallTimer = setTimeout(() => this.onStall(), this.stallMs)
    this.stallTimer.unref?.()
  }

  private disarmStall(): void {
    clearTimeout(this.stallTimer)
    this.stallTimer = undefined
    this.stalled = false
  }

  private onStall(): void {
    this.stallTimer = undefined
    if (!this.turnOpen || this.stalled) return
    this.stalled = true
    const minutes = Math.max(1, Math.round(this.stallMs / 60_000))
    this.appendSystem(
      `No response from ChatGPT for ${minutes} min; the reply is still running. Press Stop to interrupt it and send the message again.`,
      'warning',
    )
    lifecycleLog('codex_turn_stalled', { sessionId: this.session.id, stallMs: this.stallMs })
  }

  private trackStall(event: AgentEvent): void {
    switch (event.kind) {
      case 'turn.started':
        this.turnOpen = true
        this.openTools.clear()
        break
      case 'turn.completed':
      case 'session.exited':
        this.turnOpen = false
        this.openTools.clear()
        this.disarmStall()
        return
      case 'tool.started':
        this.openTools.add(event.id)
        break
      case 'tool.completed':
        this.openTools.delete(event.id)
        break
    }
    if (this.stalled) {
      this.stalled = false
      this.appendSystem('ChatGPT is responding again.', 'warning')
    }
    this.armStall()
  }

  // ── Input ──────────────────────────────────────────────────────────────

  submit(text: string, submissionId?: string, userText = text, accepted?: () => void): void {
    // An answer sent instead of the plan card is the answer to it.
    this.withdrawPlan()
    const item = { id: submissionId ?? '', text, userText, accepted, createdAt: Date.now() }
    if (submissionId && this.held.hold(item)) return
    this.send(item)
  }

  /** Messages sent during a turn wait for its end (codex-held-submissions.ts). */
  private heldSubmissions?: CodexHeldSubmissions
  private get held(): CodexHeldSubmissions {
    return (this.heldSubmissions ??= new CodexHeldSubmissions(
      this.session,
      () => this.turnOpen || this.agent.running || this.delivering > 0 || !!this.recovering,
      (item) => this.send(item),
    ))
  }

  private send(item: HeldSubmission): void {
    this.delivering++
    void this.deliver(item.text, item.id || undefined, item.userText, item.accepted).finally(() => {
      this.delivering--
      this.held.next()
    })
  }

  /** The chat's actions on a message that still waits: steer, cancel. */
  action(id: string, action: string): void {
    if (action === 'steer') this.held.steer(id)
    else if (action === 'cancel') this.held.cancel(id)
  }

  /** Escape: the messages that still wait go back to their senders. */
  returnQueue(): string[] {
    return this.held.returnAll()
  }

  showStatus(text: string, submissionId?: string): void {
    const account = this.runtime.knownAccount()
    const auth = !account || account.checkFailed ? 'unknown' : account.loggedIn ? 'signed in' : 'signed out'
    const status = `ChatGPT status · account: ${auth} · model: ${this.agent.model ?? 'default'} · next-turn effort: ${this.agent.reasoningEffort ?? 'engine default'}`
    // Answered in place, like /cost: a receipt without the answer leaves the
    // chat waiting for a turn that never starts.
    this.receipt(text, submissionId, 'read', undefined, status)
    this.appendSystem(status, 'info')
  }

  /** Messages handed to the thread whose delivery has not settled yet. */
  private delivering = 0

  /** What keeps the chat awake (idle hibernation): a turn that runs, a message
   *  on its way to the thread, or a thread being resumed. */
  liveWork(): 'turn' | 'submission' | null {
    if (this.turnOpen || this.agent.running) return 'turn'
    if (this.delivering > 0 || this.recovering || this.navigation.blocked) return 'submission'
    return null
  }

  /** A turn that ended while no client was attached must not stay `working`. */
  replay(): void {
    this.activity(this.turnOpen)
    this.pushPlanLimits()
    const offer = this.navigation.current()
    if (offer)
      sendToClient(this.session.ws, {
        type: 'session:submission',
        sessionId: this.session.id,
        id: `navigation:${offer.id}`,
        text: '/rewind',
        state: 'read',
        committed: true,
        cancelable: false,
        snapshot: true,
        createdAt: Date.now(),
        localResponse: offer.detail,
        navigation: offer,
      })
  }

  /** The ChatGPT plan windows for the status row under the chat input, tagged
   *  as codex usage (the webview never shows them in a Claude chat). Read
   *  through the runtime's account cache; an unreadable account sends nothing
   *  and the row says it has no plan data. */
  pushPlanLimits(): void {
    void this.runtime
      .rateLimits()
      .catch(() => null)
      .then((limits) => {
        // Without plan data a known context count still goes to the row.
        if (this.disposed || (!limits && !this.context)) return
        const usage = codexPlanUsage(limits, this.session.model ?? null, this.session.effort ?? null, this.context)
        sendToClient(this.session.ws, { type: 'session:usage', sessionId: this.session.id, usage })
      })
  }

  /** Ctrl+C, or Escape typed in the console (as a CLI console stops its turn). */
  input(data: string): boolean {
    if (!data.includes('\x03') && data !== '\x1b') return false
    void this.agent.interrupt().catch(() => undefined)
    this.activity(false)
    return true
  }

  /** Receipts carry `userText`: the client's identity of this submission. */
  private async deliver(
    text: string,
    submissionId: string | undefined,
    userText: string,
    accepted?: () => void,
  ): Promise<void> {
    let command: ReturnType<typeof codexChatCommand> = null
    try {
      if (this.navigation.blocked) throw new Error('History navigation is unconfirmed. Open /rewind before sending.')
      if (submissionId) {
        const original = submissionOriginal(this.session, submissionId)
        this.navigation.store.remember(submissionId, original ?? { text: userText, attachments: [] })
      }
      // Queued behind an app-server restart, then sent to the resumed thread.
      if (this.recovering) await this.recovering
      // The server's sign-in changed: the next turn runs on the current one.
      await this.leaveReplacedHost()
      const account = await this.runtime.accountStatus()
      if (!account.loggedIn) {
        // A failed account read (proxy 407, untrusted CA, no route) is shown as
        // such — never as "not signed in".
        const message =
          account.checkFailed && account.error
            ? describeCodexError(account.error)
            : (account.error && account.error.kind !== 'other' ? account.error : loginRequired()).message
        this.receipt(userText, submissionId, 'uncertain', message)
        sendToClient(this.session.ws, { type: 'codex:auth', sessionId: this.session.id, ...account })
        this.appendSystem(message, 'error')
        return
      }
      // A declared chat command (CODEX_CHAT_COMMANDS) runs through app-server,
      // as the Claude CLI runs its own; sent as text it was a paid model turn
      // that did nothing the user asked for.
      command = codexChatCommand(text)
      // A prompt for the model passes the chat's UserPromptSubmit hooks first,
      // as Claude Code runs them before the model sees it.
      const hooks = command ? null : await runPromptSubmit(this.session, userText)
      if (hooks?.blocked) {
        accepted?.()
        this.receipt(
          userText,
          submissionId,
          'read',
          undefined,
          `Not sent: a UserPromptSubmit hook blocked it. ${hooks.blocked}`,
        )
        return
      }
      const prompt = hooks?.context.length ? withLeadingContextBlock(text, hooks.context.join('\n\n')) : text
      const answer = command
        ? await command.run(this, command.args, submissionId)
        : await this.agent.send(prompt, submissionId, () => this.turnContext())
      accepted?.()
      this.receipt(userText, submissionId, 'read', undefined, typeof answer === 'string' ? answer : undefined)
    } catch (error) {
      const info = classifyCodexError((error as Error).message)
      // A chat command that failed started no turn: its failure is the answer,
      // and the chat is free. A message's fate stays unconfirmed.
      if (command) this.receipt(userText, submissionId, 'read', undefined, describeCodexError(info))
      else this.receipt(userText, submissionId, 'uncertain', describeCodexError(info))
    }
  }

  /** The session context the thread has not seen yet, recorded once codex took it. */
  private turnContext(): TurnContext | null {
    // Recompute live from launchConfig + synced files so mid-conversation Base
    // Prompt or CLAUDE.md/AGENTS.md edits reach the model on the very next turn.
    const instructions = this.session.launchConfig
      ? developerInstructions(this.session.launchConfig)
      : this.hooks?.instructions
    const threadId = this.agent.conversationId()
    if (instructions === undefined || !threadId) return null
    const { settingsDir } = this.session
    const choice = loadCodexChoice(settingsDir, threadId)
    const model = this.agent.model
    const next = sessionContextFor(
      choice?.context,
      instructions,
      // The effort this turn/start names, so the line never says another one.
      modelLine(model, this.agent.reasoningEffort ?? effectiveEffort(model, this.session.effort, this.runtime)),
    )
    if (!next) return null
    return {
      text: next.text,
      delivered: () =>
        writeCodexChoice(settingsDir, threadId, { ...loadCodexChoice(settingsDir, threadId), context: next.record }),
    }
  }

  private receipt(
    text: string,
    id: string | undefined,
    state: 'read' | 'uncertain',
    warning?: string,
    localResponse?: string,
  ): void {
    if (!id) return
    publishSubmission(this.session, {
      type: 'session:submission',
      sessionId: this.session.id,
      id,
      text,
      state,
      cancelable: false,
      ...(warning ? { warning } : {}),
      ...(localResponse ? { committed: true, localResponse } : {}),
      createdAt: Date.now(),
    })
  }

  // ── Chat commands (CODEX_CHAT_COMMANDS) ────────────────────────────────

  /** `/compact [instructions]` (typed, or the Compact button). Codex
   *  compaction takes no instructions. */
  async compactCommand(): Promise<void> {
    // PreCompact before Bridge asks for it, as Claude runs it before /compact.
    void runObservedLifecycle(this.session, { event: 'PreCompact', trigger: 'manual' })
    this.manualCompactions++
    try {
      await this.agent.compact()
    } finally {
      this.manualCompactions--
    }
  }

  /** Compactions the chat asked for that have not ended: codex's compaction
   *  items meanwhile are theirs, not codex's own (auto). */
  private manualCompactions = 0

  async renameCommand(text: string): Promise<void> {
    const rename = parseRenameCommand(text)
    const targetTitle = rename?.name || (await deriveSessionTitleAsync(this.session))
    if (!targetTitle) return
    await this.agent.rename(targetTitle)
    publishSessionTitle(this.session, targetTitle, 'custom')
    const threadId = this.agent.conversationId() ?? this.session.id
    const at = Date.now()
    this.inOrder(() => this.write({ kind: 'session.title', threadId, at, title: targetTitle, source: 'custom' }))
  }

  /** The chat's thread and folder on its app-server (app-server-commands.ts). */
  commandTarget(): CommandTarget {
    return { rpc: this.agent.host.rpc, threadId: this.agent.conversationId(), cwd: this.session.cwd }
  }

  /** `/branch`: codex copies the thread here (thread/fork) and the chat goes
   *  on with the copy; the original stays a conversation of this chat. */
  async branchCommand(): Promise<string | void> {
    const threadId = this.agent.conversationId()
    // codex has nothing saved to copy before the thread's first turn.
    if (!threadId || !this.agent.hasTurns) return 'This chat has no ChatGPT conversation yet: send a message first.'
    if (this.turnOpen || this.current.running) throw new Error('Wait for the current reply to finish, or press Stop.')
    const { thread } = await this.agent.host.rpc.request<{ thread: { id: string } }>('thread/fork', { threadId })
    copyThreadTranscript(this.transcript, threadId, thread.id)
    copyChoiceRecord((id) => choiceFile(this.session.settingsDir, id), threadId, thread.id)
    await this.replaceThread(thread.id)
    return `Branched: this chat now continues on a copy of the conversation. /resume ${threadId} returns to the original.`
  }

  /** `/model [id]` (codex-model-command.ts). */
  async modelCommand(args: string): Promise<string> {
    return codexModelCommand(this.session, args, await this.runtime.models())
  }

  /** `/hooks`: the hooks Bridge runs for this ChatGPT chat. */
  hooksCommand(): string {
    return describeSessionHooks(this.session.id, (hook) => hook.codexToolHook === true && !hook.antigravityHook)
  }

  /** `/clear`: a new thread in this chat (thread/start). */
  clearCommand(): Promise<void> {
    return this.replaceThread(undefined)
  }

  /** `/resume`: the chat's own saved conversations; `/resume <id>` continues
   *  one of them in this chat (thread/resume). */
  async resumeCommand(args: string): Promise<string | void> {
    const id = args.trim()
    const saved = this.savedThreads()
    if (!id) {
      if (!saved.length) return 'This chat has no other conversations to resume.'
      return [
        'Conversations of this chat, newest first. Send /resume <id> to continue one here:',
        ...saved.map(
          (thread) =>
            `• ${thread.prompt || '(no prompt)'} — ${new Date(thread.at).toISOString().slice(0, 16).replace('T', ' ')} — /resume ${thread.id}`,
        ),
      ].join('\n')
    }
    if (id === this.agent.conversationId()) return 'This conversation is already open.'
    if (!saved.some((thread) => thread.id === id))
      return `${id} is not one of the conversations of this chat. Send /resume to list them.`
    await this.replaceThread(id)
  }

  /** `/plan [request]`: Plan collaboration mode (collaborationMode/list names
   *  it); with a request, the request goes to the thread in that mode. */
  async planCommand(args: string, submissionId: string | undefined): Promise<string | void> {
    if (!this.agent.chooseCollaboration('plan'))
      return 'This ChatGPT server offers no Plan mode (collaborationMode/list does not name it).'
    saveCodexChoice(this.session, { collaborationMode: 'plan' })
    sendToClient(this.session.ws, {
      type: 'session:codex-collaboration',
      sessionId: this.session.id,
      codexCollaboration: this.agent.collaboration,
    })
    const request = args.trim()
    if (request) await this.agent.send(request, submissionId, () => this.turnContext())
  }

  // ── Plan approval (plan-approval.ts, one card for every engine) ─────────
  // codex ends a Plan-mode turn with its `plan` item and its own TUI then asks
  // "Implement this plan?". Bridge asks it on the common plan card: approval
  // leaves Plan and sends codex's own implementation message; a rejection
  // stays in Plan; a message, a command or Stop sent instead withdraws it.

  private proposedPlan: { turnId: string; text: string } | undefined
  private planAsk: AbortController | undefined

  private offerPlan(turnId: string, status: 'completed' | 'interrupted' | 'failed'): void {
    const plan = this.proposedPlan
    this.proposedPlan = undefined
    // A message sent during the turn was steered into it, so the plan already
    // answers it; one sent after the card appears withdraws it (submit).
    if (!plan || plan.turnId !== turnId || status !== 'completed') return
    if (this.agent.collaboration.selected !== 'plan') return
    this.withdrawPlan()
    const ask = new AbortController()
    this.planAsk = ask
    askPlanApproval(this.session, plan.text, ask.signal).then(
      (answer) => {
        if (this.planAsk === ask) this.planAsk = undefined
        if (answer.action === 'accept' && !this.disposed) this.implementPlan()
      },
      () => {
        if (this.planAsk === ask) this.planAsk = undefined
      },
    )
  }

  /** A plan card still on screen is withdrawn (its question no longer stands). */
  private withdrawPlan(): void {
    this.planAsk?.abort(new Error('plan withdrawn'))
    this.planAsk = undefined
  }

  private implementPlan(): void {
    if (!this.agent.chooseCollaboration('default')) {
      this.appendSystem(
        'The plan was approved, but this ChatGPT server offers no Default mode to implement it in.',
        'warning',
      )
      return
    }
    saveCodexChoice(this.session, { collaborationMode: 'default' })
    sendToClient(this.session.ws, {
      type: 'session:codex-collaboration',
      sessionId: this.session.id,
      codexCollaboration: this.agent.collaboration,
    })
    this.submit(PLAN_IMPLEMENTATION_MESSAGE)
  }

  // ── Output ─────────────────────────────────────────────────────────────

  private onEvent(raw: AgentEvent): void {
    if (this.disposed) return
    if (raw.kind === 'turn.requestAccepted' && raw.clientUserMessageId)
      this.navigation.store.accepted(raw.clientUserMessageId, raw.turnId)
    this.hooks?.console?.(this.console.render(this.explain(raw)))
    if (raw.kind === 'session.exited') {
      this.trackStall(raw)
      // Our own stop ends the thread; anything else is the app-server dying.
      if (raw.reason === 'codex app-server exited') this.recover(raw.code)
      return
    }
    this.trackStall(raw)
    const event = this.explain(raw)
    switch (event.kind) {
      case 'turn.started':
        this.activity(true)
        break
      case 'turn.completed':
        this.flushStream()
        this.offerPlan(event.turnId, event.status)
        this.activity(false)
        void runObservedLifecycle(this.session, turnEndHook(event.status, event.error?.message))
        // The thread is free once codex's own session saw the end too.
        setImmediate(() => this.held.next())
        // A turn error codex already reported as a notice is counted there.
        if (event.status === 'failed' && event.error && !event.errorReported)
          this.recordError(raw.kind, event.error.message)
        this.pushPlanLimits()
        break
      case 'notice':
        // A retried error is transient; the final outcome is the turn's.
        if (event.level === 'error' && !event.willRetry) this.recordError(raw.kind, event.message)
        break
      case 'message.assistant.delta':
        this.streamDelta(event.id, event.delta)
        break
      case 'message.assistant':
        this.endStream(event.id)
        if (event.plan) this.proposedPlan = { turnId: event.turnId, text: event.text }
        break
      case 'model.rerouted':
        this.session.model = event.to
        break
      case 'session.title':
        publishSessionTitle(this.session, event.title, event.source)
        break
      // `usage` is not counted here: it is projected into the transcript
      // (`api_usage` entry) and the live counters fold it from there, like a
      // Claude usage line (session-jsonl-stats.ts). Its count of the context
      // window goes to the chat's row as every engine's does.
      case 'usage': {
        const fact = codexContextFact(event)
        if (fact) {
          this.context = { fact, at: new Date(event.at).toISOString() }
          this.pushPlanLimits()
        }
        break
      }
      case 'tool.started':
        this.session.mcpCallCount++
        break
      // codex compacting on its own (auto); the chat's /compact ran its
      // PreCompact when it was asked for (compactCommand).
      case 'context.compacting':
        if (!this.manualCompactions) void runObservedLifecycle(this.session, { event: 'PreCompact', trigger: 'auto' })
        break
      case 'context.compaction':
        void runObservedLifecycle(this.session, {
          event: 'PostCompact',
          trigger: this.manualCompactions ? 'manual' : 'auto',
        })
        break
    }
    this.inOrder(() =>
      hasRemoteImages(event) ? inlineRemoteImages(event).then((ready) => this.write(ready)) : this.write(event),
    )
  }

  private write(event: AgentEvent): void {
    const entries = this.projector.project(event)
    if (entries.length) this.append(entries)
  }

  // Journal writes wait behind a remote picture the server is fetching
  // (codex/codex-media.ts): the journal keeps the order of the events.
  private readonly journalOrder = new InOrder((error) =>
    warnLog('codex transcript write failed', { sessionId: this.session.id, error: String(error) }),
  )

  private inOrder(step: () => void | Promise<void>): void {
    this.journalOrder.run(step)
  }

  /** The dashboard Errors card counts codex failures beside Claude's. */
  private recordError(kind: string, message: string): void {
    void recordApiError({
      sessionId: this.agent.conversationId(),
      userName: this.session.userName,
      engine: 'codex',
      errorType: providerErrorType(message),
      raw: `${kind}: ${message}`,
    })
  }

  /** Transport failures in plain language (TLS, 407, unauthorized). */
  private explain(event: AgentEvent): AgentEvent {
    if (event.kind === 'stream.gap') {
      return {
        kind: 'notice',
        threadId: event.threadId,
        at: event.at,
        level: 'warning',
        message: `Engine event history is incomplete (${event.droppedEvents} early events omitted). Reread the engine's authoritative history before relying on this transcript.`,
      }
    }
    if (event.kind === 'turn.completed' && event.status === 'failed' && event.error) {
      return { ...event, error: { ...event.error, message: this.describe(event.error.message) } }
    }
    if (event.kind === 'notice' && event.level === 'error') {
      return { ...event, message: this.describe(event.message) }
    }
    return event
  }

  /** A sign-in failure on an app-server the Codex terminal replaced is that
   *  replacement, not an expired sign-in: the next message moves the chat. */
  private describe(text: string): string {
    return describeCodexErrorOnHost(text, this.agent.hostRetired)
  }

  private append(entries: CodexTranscriptEntry[]): void {
    try {
      fs.mkdirSync(path.dirname(this.transcriptPath), { recursive: true })
      fs.appendFileSync(this.transcriptPath, entries.map((e) => JSON.stringify(e) + '\n').join(''), { mode: 0o600 })
      noteAppended(this.transcriptPath)
    } catch (error) {
      warnLog('codex transcript append failed', { sessionId: this.session.id, error: String(error) })
    }
  }

  appendSystem(text: string, level: 'info' | 'warning' | 'error'): void {
    this.hooks?.console?.(this.console.notice(level, text))
    const threadId = this.agent.conversationId()
    if (!threadId) return
    const at = Date.now()
    this.inOrder(() => this.write({ kind: 'notice', threadId, at, level, message: text }))
  }

  appendSwitchMarker(marker: import('../conversation/switch-record').SwitchMarkerEntry): void {
    this.inOrder(() => this.writeSwitchMarker(marker))
  }

  private writeSwitchMarker(marker: import('../conversation/switch-record').SwitchMarkerEntry): void {
    const parent = lastUuid(this.transcriptPath)
    const entry = { ...marker, parentUuid: parent } as unknown as CodexTranscriptEntry
    this.append([entry])
    this.projector.resetParent(marker.uuid)
  }

  private activity(working: boolean): void {
    sendToClient(this.session.ws, {
      type: 'session:activity',
      sessionId: this.session.id,
      rawTitle: '',
      isWorking: working,
      hookDriven: true,
      promptReady: !working,
      waiting: false,
    })
  }

  // Live text: a streaming stub keyed by the item id; the projected entry
  // with the same message.id replaces it (webview mergeAssistantEntry).
  private streamDelta(id: string, delta: string): void {
    if (!this.stream || this.stream.id !== id) {
      this.flushStream()
      this.stream = { id, text: '', sentAt: 0 }
    }
    const s = this.stream
    const firstChunk = s.text === ''
    s.text += delta
    if ((this.session.streamProtocol ?? 0) >= 1 && !firstChunk) {
      sendToClient(this.session.ws, {
        type: 'streaming:delta',
        sessionId: this.session.id,
        msgId: id,
        blockIdx: 0,
        appendText: delta,
        kind: 'text',
      })
      return
    }
    if (firstChunk || Date.now() - s.sentAt >= STREAM_THROTTLE_MS) this.sendStub()
    else s.timer ??= setTimeout(() => this.sendStub(), STREAM_THROTTLE_MS)
  }

  private sendStub(): void {
    const s = this.stream
    if (!s) return
    clearTimeout(s.timer)
    s.timer = undefined
    s.sentAt = Date.now()
    sendToClient(this.session.ws, {
      type: 'streaming:entry',
      sessionId: this.session.id,
      entry: {
        type: 'assistant',
        uuid: `stream:${s.id}`,
        timestamp: new Date().toISOString(),
        engine: 'codex',
        message: { id: s.id, role: 'assistant', content: [{ type: 'text', text: s.text }] },
        __streaming: true,
      },
    })
  }

  private flushStream(): void {
    if (this.stream?.timer) this.sendStub()
    this.stream = undefined
  }

  private endStream(id: string): void {
    if (this.stream?.id === id) {
      clearTimeout(this.stream.timer)
      this.stream = undefined
    }
  }
}
