// Starts a ChatGPT chat: the session a client talks to, its thread, its
// console and its transcript watcher. VirtualPty maps kill and Ctrl+C to stop
// and interrupt; CodexSessionBinding does the rest of the PTY's work.
// JsonlWatcher follows the projected journal while Codex resumes from its own
// rollout.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import type { WebSocket as WS } from 'ws'
import { config as bridgeConfig } from '../config'
import { codexAgentRoles, holdToolLimits } from '../codex/agent-roles'
import { codexUnavailableReason } from '../codex/availability'
import type { CodexRuntime } from '../codex/codex-runtime'
import type { CodexAgentSession } from '../codex/codex-session'
import { bridgeMcpThreadConfig, mergeTables } from '../codex/config-toml'
import { consoleBanner } from '../codex/console-render'
import { VirtualPty } from '../codex/virtual-pty'
import { eventBus } from '../events/bus'
import { runObservedLifecycle } from '../hooks/bridge-lifecycle'
import { HOOK_SYNC_ERROR, refreshCodexToolHooks } from '../hooks/codex-tool-hooks'
import { continueHookNotices, queueConfigurationNotice } from '../hooks/hook-notices'
import { clearSession as clearHooks } from '../hooks/registry'
import { debugLog } from '../logging'
import { lifecycleLog } from '../logging/lifecycle'
import type { PtySession, SessionConfig } from '../types/pty'
import { bindCodex } from './codex-bindings'
import { earlierMessages, shouldEmitInitialConsoleHistory, showTransferredTurns } from './codex-console-history'
import { interruptOrLog } from './codex-local-status'
import { CodexSessionBinding } from './codex-session-binding'
import { CodexThreadStart, type CodexPlacement } from './codex-thread-start'
import { elicitInChat } from './mcp-elicitation'
import { holdMcpEndpoint, mcpIdentity } from './mcp-tasks'
import { attachOutputDebounce } from './session-io'
import { attachSessionJsonlWatcher } from './session-jsonl-wiring'
import { startupStep } from './session-startup'
export interface CodexSessionDeps {
  runtime: CodexRuntime
  /** Registers the session (sessions map + admission release). */
  register(session: PtySession): void
  /** Same finalizer the PTY exit handler of a Claude session calls. */
  finalizeExit(sessionId: string, exitCode: number): void
  recordCompactLink(oldId: string, newId: string): void
  /** Where Claude-compatible transcripts live (tests point it at a temp dir). */
  projectsDir?: string
  /** Silence of a running turn (no event, no tool) that is a stall. Default: CodexTurnWatch. */
  stallMs?: number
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
  const { settingsDir, resumeThreadId } = placement
  fs.mkdirSync(settingsDir, { recursive: true })
  const mcpEndpoint = await startupStep(signal, 'Preparing MCP', () => mcpIdentity(tokenId, settingsDir))
  signal?.throwIfAborted()
  // A server without a working codex refuses the chat with the reason instead
  // of a raw spawn error (the selector already shows the group as unavailable).
  const availability = await startupStep(signal, 'Checking Codex availability', () => deps.runtime.availability())
  if (!availability.available) throw new Error(`ChatGPT is unavailable: ${availability.reason}`)
  const host = await startupStep(signal, 'Starting Codex host', () => deps.runtime.host()).catch((error: unknown) => {
    throw new Error(`ChatGPT is unavailable: ${codexUnavailableReason(error)}`, { cause: error })
  })
  signal?.throwIfAborted()
  const roles = codexAgentRoles(
    { bearerHash: config.bearerHash, cwd: config.cwd || '', settingsDir },
    (source, error) => queueConfigurationNotice({ id: sessionId }, source, error),
  )
  const url = `http://127.0.0.1:${bridgeConfig.port}/mcp/${mcpEndpoint.id}`
  const threadConfig = mergeTables(bridgeMcpThreadConfig({ url, token: mcpEndpoint.token }), roles.config)
  const previousMessages = await earlierMessages(config, placement, deps.projectsDir, signal)
  const start = await CodexThreadStart.prepare(
    {
      id: sessionId,
      config,
      placement,
      runtime: deps.runtime,
      host,
      projectsDir: deps.projectsDir,
      threadConfig,
      // An MCP server's question: the session's Elicitation hooks, then the chat's card.
      elicit: (request, asked) => elicitInChat(session, request, asked),
    },
    signal,
  )
  // The binding is created below; the virtual PTY always drives its current
  // agent, which changes when the thread is resumed on a restarted app-server.
  let binding!: CodexSessionBinding
  const vpty = new VirtualPty(
    {
      interrupt: () => interruptOrLog(() => binding.agent.interrupt()),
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
    effort: start.options.effort ?? null,
    model: start.options.model ?? null,
    bearerHash: config.bearerHash,
    streamProtocol: config.protocolVersion ?? 0,
    resumeNotFound: placement.resumeNotFound,
    // The chat's launch context (standing instructions and the rest) travels
    // with the chat to the next engine on a switch, as for a Claude session.
    launchConfig: { ...config, carryRegistrations: undefined },
    ...(config.conversation ? { conversation: config.conversation } : {}),
  }
  await startupStep(signal, 'Syncing Codex hooks', () => refreshCodexToolHooks(session, signal))
  holdToolLimits(session, roles.limits)
  const releaseEndpoint = holdMcpEndpoint(session)
  let agent: CodexAgentSession | undefined
  try {
    const opened = await start.first(signal, (first) => (agent = first))
    const { transcript, resumed } = opened
    const threadId = opened.agent.conversationId()!
    session.model = opened.agent.model
    session.effort = opened.effort ?? null
    session.cliConversationId = resumed ? threadId : null
    session.resumeNotFound = opened.resumeNotFound
    if (opened.freshThread) session.resumedOnFreshThread = true
    binding = new CodexSessionBinding(session, opened.agent, deps.runtime, transcript, config.cwd, {
      reopen: (id, model, on) => start.reopen(session, id, model, on),
      open: (id, model) => start.open(session, id, model, binding.agent),
      onDead: (code) => vpty.markExited(code),
      console: (data) => vpty.emit(data),
      stallMs: deps.stallMs,
      instructions: start.instructions,
    })
    bindCodex(session, binding)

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
        resumedSameThread: Boolean(resumed && threadId === resumeThreadId),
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
    showTransferredTurns(session, config, vpty)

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
      resumeRequested: Boolean(resumeThreadId),
      resumeConversationId: resumeThreadId,
      resumeNotFound: opened.resumeNotFound,
      settingsDirFound: Boolean(resumeThreadId) && !placement.resumeNotFound,
      settingsDirSource: resumeThreadId ? 'found' : 'fresh',
    })
    debugLog('codex session created', { sessionId, threadId, resumed })
    return session
  } catch (error) {
    releaseEndpoint()
    binding?.dispose()
    void agent?.stop('startup_failed').catch(() => {})
    clearHooks(session.id)
    throw error
  }
}
