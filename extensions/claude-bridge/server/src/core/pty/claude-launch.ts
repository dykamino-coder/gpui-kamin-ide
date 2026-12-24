import { claudeReattached } from './engine-reattached'
import { nativePermissionModes } from './native-permission-modes'
// effort, its permission mode, the per-session settings and CLAUDE.md, synced
// user data, the environment, the live streaming proxy, the CLI mod transport,
// the spawn itself and what watches the running CLI (JSONL, status line, exit).
// The CLI writes its own transcript, so a resumed segment's transcript is
// restored from the archive and repaired here before the CLI reads it.
// ============================================================================

import { randomUUID } from 'crypto'
import fs from 'fs'
import path from 'path'
import { forgetClaudeMode, noteLaunchedClaudeMode, restoredClaudeMode, retainClaudeMode } from './claude-permissions'
import { createProxyUsageRecorder } from '../stats/proxy-usage'
import { devCli, waitForDevCliStartup } from './dev-cli'
import { mcpIdentity } from './mcp-tasks'
import { ResumeNotFoundError } from './session-resume-not-found'
import type { PtySession } from '../types/pty'
import { claudeToolSchemaEnv, DEFAULT_SESSION_MODEL } from '../config'
import { debugLog, warnLog, infoLog } from '../logging'
import { lifecycleLog } from '../logging/lifecycle'
import { attachSessionJsonlWatcher } from './session-jsonl-wiring'
import { ensureSegmentTranscript } from '../conversation/conversation'
import { sendToClient, attachStartupAutoResponder, attachOutputDebounce } from './session-io'
import { refreshClaudePostHooks, refreshedInOpenChats } from '../hooks/claude-live-post'
import { HOOK_RELAY_TOKEN_ENV } from '../hooks/command-relay'
import { buildSessionEnv as buildEnv, modelForResume } from './session-env'
import { watchSessionStatusLine } from './session-statusline'
import { buildSessionClaudeArgs } from './session-plugin-args'
import { writeSessionSettings, writeSessionClaudeMd, applySyncData } from './session-settings'
import {
  noteSyncedInstructionsUpdated,
  recordInitialSyncedInstructions,
  syncedInstructionsBaseline,
} from './instruction-note'
import { queueConfigurationNotice, flushHookNotices } from '../hooks/hook-notices'
import { modelForResumeWithSelection } from './model-selection'
import { effortForResume } from './effort-selection'
import { repairTranscriptForResume, lastModelEntryForResume } from './session-resume-helpers'
import { startClaudeNetworkProxy } from '../network/claude-proxy'
import { claudeStreamingEnabled } from '../network/environment'
import { claudeUpstreamProxy } from '../network/transport'
import { getStreamingSettings } from '../proxy/streaming-settings'
import { withSyncSnapshotLock } from '../sync/lock'
import { createCliModTransport, CLI_MOD_PLUGIN } from './cli-mod-transport'
import { CliHandlerConditions, hasCliHandlerConditions } from '../hooks/cli-handler-conditions'
import { BASH_HOME_ENV } from '../hooks/hook-environment'
import { sessionCliControl } from './session-cli-control'
import { getSessionInputSnapshot } from './session-input-coordinator'
import { interruptSessionToolCalls } from './mcp-foreground-calls'
import type { EngineDriver, EngineLaunch } from './engine-driver'
import { claudeModelSwitch } from './claude-model-switch'
import { changeClaudeSettings } from './claude-turn'
import { claudeNativeCapacity, listClaudeModels } from './claude-models'
import { carryHeldNotices } from './claude-held-notices'
import { claudeContinuation } from './claude-journal'
import { spawnInteractivePty, interactiveSession, wireInteractiveLifecycle } from './pty-launch'
import { attachClaudeCommandReceipts } from './claude-command-receipts'
export { attachClaudeCommandReceipts } from './claude-command-receipts'
import { startupStep } from './session-startup'
import { nativeConversationIdentity } from './session-conversation-identity'
import { claudeInputGrammar } from './claude-input-grammar'
import { attachClaudeInputControl } from './claude-input-control'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.claude-launch')
/** Claude Code's `--effort` scale (live-switch.ts EFFORT_LEVELS). */
const CLAUDE_EFFORTS: ReadonlySet<string> = new Set(['low', 'medium', 'high', 'xhigh', 'max'])
export const claudeDriver: EngineDriver = {
  id: 'claude',
  reattached: claudeReattached,
  firstPrompt: null, // its hand-off is bounded by the delivery receipt (cli-submissions.ts)
  modelSwitch: claudeModelSwitch,
  permissionModes: nativePermissionModes,
  inputGrammar: claudeInputGrammar,
  terminalCommands: {
    resume: 'resume',
    continue: 'resume',
    clear: 'clear',
    reset: 'clear',
    new: 'clear',
    compact: 'compact',
  },
  terminalCommandPromptFallback: ['resume', 'clear'],
  terminalCommandRequiresArgument: ['resume'],
  informationCommands: {
    help: { opensPanel: true, source: 'session-menu' },
  },
  userConfiguration: {
    reloadSkillsCommand: '/reload-skills',
    retainOnRefreshFailure: true,
    hookInOpenChats: refreshedInOpenChats,
    refresh: (session) => {
      if (session.bearerHash) {
        refreshClaudePostHooks(session)
        applySyncData(session.settingsDir, session.bearerHash, session.cwd, (source, error) =>
          queueConfigurationNotice(session, source, error),
        )
        noteSyncedInstructionsUpdated(session)
        flushHookNotices(session)
      }
    },
  },
  resume: 'native',
  switchTurn: {
    working: (session) => {
      const state = getSessionInputSnapshot(session)
      return state.promptObserved && !state.promptReady
    },
    interrupt: (session) => {
      if (!sessionCliControl(session)?.interrupt()) session.pty.write('\x1b')
      interruptSessionToolCalls(session)
    },
  },
  liveSource: 'proxy',
  listModels: listClaudeModels,
  nativeCapacity: async (model) => claudeNativeCapacity(model),
  prepareNativeResume: repairTranscriptForResume,
  launch: launchClaude,
  // A swept Claude transcript comes back from the archive (INC-2026-0054) and
  // is repaired before the CLI reads it; without one the segment continues in
  // a new session that gets the whole conversation.
  async prepareSegmentResume(segment, config) {
    if (!(await ensureSegmentTranscript(segment))) {
      if (config.claudePermissionMode && config.noSpawnOnNotFound) throw new ResumeNotFoundError()
      return false
    }
    await repairTranscriptForResume(segment.settingsDir, segment.nativeId!)
    return true
  },
  // The other engines' turns are written into its own transcript while it
  // does not run (claude-journal.ts).
  continuation: claudeContinuation,
  openedNativeId: nativeConversationIdentity,
  // A codex-only level such as `minimal` has no Claude `--effort`: Claude
  // starts on its default then.
  switchEffort: (effort) => (CLAUDE_EFFORTS.has(effort) ? effort : undefined),
  changeSettings: changeClaudeSettings,
  // A pick restarts the CLI; one restart at idle, never mid-turn (deferred-settings.ts).
  settingsAtIdle: true,
  typedModelCommand: true,
  // The first engine switch assigns a new logical chat id. The chat's Claude
  // mode must survive returning to another native segment, including a cold
  // resume.
  conversationAssigned(session, conversationId) {
    const mode = session.launchConfig?.claudePermissionMode
    if (mode) retainClaudeMode(session, mode, conversationId)
  },
  forgetConversation(tokenId, conversationId) {
    try {
      forgetClaudeMode(tokenId, conversationId)
    } catch {
      warnLog('Could not remove the saved Claude permission mode for the deleted conversation')
    }
  },
}
/** Spawn `claude` CLI with per-session settings.json containing MCP config. */
async function launchClaude(launch: EngineLaunch): Promise<PtySession> {
  const { userName, tokenId, config, sessionId, settingsDir, host, signal } = launch
  const { settingsDirSource, requestedResumeId, resumeNotFound } = launch
  const developmentCli = devCli()
  if (developmentCli?.startupDelay)
    await startupStep(signal, 'Waiting for Claude', () => waitForDevCliStartup(developmentCli, signal))
  const mcpToken = randomUUID() // per-session secret for MCP endpoint auth
  // --model wins over the model saved in a Claude Code transcript. Preserve a
  // resumed conversation's last model before updating the default for fresh
  // sessions; an explicit model change from the client still wins.
  if (config.resumeConversationId && !config.model) {
    // Выбор пользователя сильнее расшифровки, пока он СВЕЖЕЕ последнего
    // ответа: горячая смена модели до первого ответа в JSONL не записывается,
    // и без этого респаун молча возвращал прежнюю модель (INC-2026-0053).
    const previousModel = modelForResumeWithSelection(
      config.resumeConversationId,
      lastModelEntryForResume(settingsDir, config.resumeConversationId),
    )
    if (previousModel) {
      config.model = modelForResume(previousModel)
    }
  }
  // INC-2026-0099: `--effort` always outranks the level the CLI would restore,
  // so a respawn must carry the conversation's level instead of the default.
  if (config.resumeConversationId && !config.effort) {
    config.effort = effortForResume(settingsDir, config.resumeConversationId) ?? undefined
  }
  // Create session directory + settings (overwrites existing on restart)
  if (requestedResumeId || config.resumeConversationId || config.conversation) {
    config.claudePermissionMode ??= restoredClaudeMode(
      tokenId,
      config.conversation?.id ?? requestedResumeId ?? config.resumeConversationId,
      settingsDir,
      host.followCompactLinks,
    )
  }
  // У каждого CLI свой неизменяемый файл: общий settingsDir может получить другой resume, пока этот
  // процесс ещё читает настройки; файл вместо JSON в argv позволяет передавать большие hooks.
  const cliSettingsFile = path.join(settingsDir, `.bridge-hooks-${sessionId}.json`)
  const removeCliSettings = () => {
    try {
      fs.unlinkSync(cliSettingsFile)
    } catch {
      // Каталог уже мог быть удалён при cleanup сессии.
    }
  }
  let pty: ReturnType<typeof import('node-pty').spawn> | undefined
  let cliMod: Awaited<ReturnType<typeof createCliModTransport>>
  let args: string[] | undefined
  let registered = false
  let streamingProxy: { port: number; caCertPath: string; stop: () => Promise<void>; interrupt: () => void } | undefined
  try {
    fs.mkdirSync(settingsDir, { recursive: true })
    const mcpEndpoint = await startupStep(signal, 'Preparing MCP', () => mcpIdentity(tokenId, settingsDir))
    const cliSettings = writeSessionSettings(
      sessionId,
      settingsDir,
      mcpToken,
      config.cwd,
      config.bearerHash,
      mcpEndpoint,
      config,
    )

    // Правила нужны и сессии без выбранной папки; cwd передаётся в динамическом промпте.
    const userCwd = config.cwd
    // Before the files: see syncedInstructionsBaseline.
    const syncedBaseline = syncedInstructionsBaseline(config.bearerHash, config.cwd || '')
    writeSessionClaudeMd(settingsDir, config.host)

    // Apply per-token synced data (skills, agents, CLAUDE.md, project files)
    if (config.bearerHash) {
      await startupStep(signal, 'Syncing Claude settings', () =>
        withSyncSnapshotLock(config.bearerHash!, () => {
          signal?.throwIfAborted()
          applySyncData(settingsDir, config.bearerHash!, userCwd, (source, error) =>
            queueConfigurationNotice({ id: sessionId }, source, error),
          )
        }),
      )
    }

    signal?.throwIfAborted()
    debugLog('Creating PTY session', { sessionId, userName, cwd: config.cwd })

    const env = { ...buildEnv(sessionId, userName), ...claudeToolSchemaEnv() }
    // Hook relay credential travels in the process environment, never in the
    // rewritten hook command — see HOOK_RELAY_TOKEN_ENV.
    env[HOOK_RELAY_TOKEN_ENV] = mcpToken

    let streamThrottle: Map<string, { timer: NodeJS.Timeout; latest: any }> | null = null
    // ── Live streaming MITM proxy (per-token toggle).
    // When enabled, we spawn a per-session proxy on an ephemeral port and
    // point the CLI's HTTPS_PROXY at it. Anthropic SSE responses are tee'd
    // into our entry-synthesizer → fanned out via WS as `streaming:entry`
    // messages. JsonlViewer renders the live entry until JSONL watcher
    // delivers the final one with the same message.id.
    const usageRecorder = createProxyUsageRecorder({ tokenId, userName }, (err) =>
      warnLog('Proxy usage accounting failed', { error: String(err) }),
    )
    if (config.resumeConversationId) usageRecorder.bind(config.resumeConversationId)
    try {
      const settings = await startupStep(signal, 'Reading streaming settings', () => getStreamingSettings(tokenId))
      if (claudeStreamingEnabled(settings, developmentCli)) {
        // Chain through any pre-existing corporate proxy. Priority:
        //   1. Bridge's own dashboard settings (DuckDB) — set via the UI's
        //      Network/Proxy panel. These are the values users actually
        //      configure on prod ("сохранил в Settings").
        //   2. Process env (HTTPS_PROXY etc) — for docker-compose-style setups.
        // Without this look-up, MITM tls.connect goes direct to api.anthropic.com
        // from inside a corp network → ECONNRESET / TLS RST.
        const upstream = claudeUpstreamProxy()
        // Per-user visibility filters, shared by the old-client (onEntryUpdate)
        // and new-client (onSnapshot) paths so both honor showSideQuests /
        // showThinkingStream identically.
        const suppressStreamEntry = (entry: any): boolean => {
          if (entry.isSidechain && !settings.showSideQuests) return true
          if (!settings.showThinkingStream) {
            const onlyThinking =
              entry.message.content.length > 0 &&
              entry.message.content.every((b: any) => b.type === 'thinking' || b.type === 'redacted_thinking')
            if (onlyThinking && entry.__streaming) return true
          }
          return false
        }
        const proxy = await startupStep(
          signal,
          'Starting streaming proxy',
          () =>
            startClaudeNetworkProxy(env, {
              ptySessionId: sessionId,
              onUsage: usageRecorder.record,
              cliConversationId: config.resumeConversationId ?? undefined,
              // Without the user's chosen model, the side-quest heuristic classifies
              // every Haiku main-thread turn as a side-quest and filters it out →
              // Haiku users saw no streaming at all.
              mainModel: config.model,
              onStatus: (info) => sendToClient(session.ws, { type: 'streaming:status', sessionId, ...info }),
              // NEW-client incremental path (protocolVersion>=1): a full entry only at
              // structural boundaries + tiny text/thinking appends between them. Sent
              // IMMEDIATELY (no throttle) so a delta never overtakes the boundary
              // snapshot that opened its block. Old clients (streamProtocol 0) get
              // nothing here and fall back to the throttled onEntryUpdate below.
              onSnapshot: (entry) => {
                if ((session.streamProtocol ?? 0) < 1) return
                if (suppressStreamEntry(entry)) return
                sendToClient(session.ws, { type: 'streaming:entry', sessionId, entry })
              },
              onDelta: (d) => {
                if ((session.streamProtocol ?? 0) < 1) return
                sendToClient(session.ws, { type: 'streaming:delta', sessionId, ...d })
              },
              onEntryUpdate: (entry, _isSideQuestFlag) => {
                // New clients drive the chat off onSnapshot+onDelta; skip the
                // per-tick full snapshot entirely for them.
                if ((session.streamProtocol ?? 0) >= 1) return
                if (suppressStreamEntry(entry)) return
                const isSideQuest = !!entry.isSidechain
                // Throttle streaming pushes: 100ms between sends per message-id.
                // Without this, ~30 sends/sec for a single turn collide in one
                // microtask flush of the bridge↔Electron WS, and the client
                // observably sees only 2 of 37 frames (start + finalize). The
                // coalescer keeps "latest entry" buffered and emits at most
                // 10 fps — visually smooth, well within ws buffer limits.
                // Final (`!__streaming`) bypasses the throttle and flushes any
                // pending buffered entry first.
                ;(session as any)._wsPushCount = ((session as any)._wsPushCount ?? 0) + 1
                const c = (session as any)._wsPushCount as number
                if (entry.message.content.length === 0 || !entry.__streaming || c % 25 === 0) {
                  infoLog('[streaming] WS push', {
                    sessionId,
                    seq: c,
                    messageId: entry.message.id,
                    streaming: entry.__streaming,
                    contentLen: entry.message.content.length,
                    sidechain: isSideQuest,
                    firstTextLen: (entry.message.content.find((b: any) => b.type === 'text') as any)?.text?.length ?? 0,
                  })
                }

                if (!streamThrottle) streamThrottle = new Map()
                const msgId = entry.message.id
                // NB: send via session.ws (not the captured ws) — the client may have
                // reattached on a fresh WebSocket after a network blip.
                if (!entry.__streaming) {
                  // Final entry — clear timer and emit synchronously.
                  const slot = streamThrottle.get(msgId)
                  if (slot?.timer) clearTimeout(slot.timer)
                  streamThrottle.delete(msgId)
                  sendToClient(session.ws, { type: 'streaming:entry', sessionId, entry })
                  return
                }
                const slot = streamThrottle.get(msgId)
                if (slot) {
                  // Already pending — overwrite buffered entry; don't reset timer.
                  slot.latest = entry
                  return
                }
                // First update for this messageId — send IMMEDIATELY (so the bubble
                // appears right away), then start a 100ms throttle window.
                sendToClient(session.ws, { type: 'streaming:entry', sessionId, entry })
                const timer = setTimeout(() => {
                  const cur = streamThrottle!.get(msgId)
                  streamThrottle!.delete(msgId)
                  // Flush the FRESHEST buffered entry. (Bug fix: the old code called a
                  // sendNow() closure that re-read streamThrottle.get(msgId) AFTER the
                  // delete above — always undefined — and fell back to the first-of-
                  // window `entry`, so every window re-sent a stale duplicate and the
                  // buffered deltas were dropped.)
                  if (cur?.latest) sendToClient(session.ws, { type: 'streaming:entry', sessionId, entry: cur.latest })
                }, 100)
                streamThrottle.set(msgId, { timer, latest: entry })
              },
            }),
          (proxy) => proxy.stop(),
        )
        streamingProxy = proxy
        infoLog('[streaming] proxy started', { sessionId, port: proxy.port, upstream: upstream || 'direct' })
      } else {
        infoLog('[streaming] disabled for token (skipping proxy)', { sessionId, tokenId })
      }
    } catch (err) {
      warnLog('[streaming] proxy failed to start (CLI continues without live capture)', {
        sessionId,
        error: String(err),
      })
    }

    signal?.throwIfAborted()

    // The CLI's cwd is always settingsDir: file operations go through MCP to the user's machine.
    // On Windows, node-pty needs .cmd extension for npm global binaries
    const claudeCmd = developmentCli?.command ?? (process.platform === 'win32' ? 'claude.cmd' : 'claude')

    cliMod = await startupStep(
      signal,
      'Starting CLI transport',
      () =>
        createCliModTransport(sessionId, {
          command: claudeCmd,
          prefix: developmentCli?.prefix ?? [],
          env,
        }),
      (transport) => transport?.dispose(),
    )
    if (cliMod) {
      env.BRIDGE_CLI_MOD_SOCKET = cliMod.socketPath
      env.BRIDGE_CLI_MOD_SESSION = sessionId
      if (hasCliHandlerConditions(sessionId)) {
        cliMod.hookConditions = new CliHandlerConditions(
          sessionId,
          path.join(settingsDir, '.claude', 'settings.local.json'),
          { cwd: config.cwd || config.host?.home, home: config.host?.home, bashHome: env[BASH_HOME_ENV] },
        )
        env.BRIDGE_CLI_MOD_HOOK_CONDITIONS = '1'
      }
    }
    fs.writeFileSync(cliSettingsFile, cliSettings, { mode: 0o600, flag: 'wx' })
    args = buildSessionClaudeArgs(config, settingsDir, cliSettingsFile)
    if (cliMod) args.push('--plugin-dir', cliMod.hookConditions ? cliMod.conditionsPlugin() : CLI_MOD_PLUGIN)
    pty = await spawnInteractivePty(launch, claudeCmd, [...(developmentCli?.prefix ?? []), ...args], env)
    pty.onExit(removeCliSettings)

    const session: PtySession = {
      ...interactiveSession(launch, pty, mcpToken, mcpEndpoint),
      effort: config.effort || 'high',
      model: config.model || DEFAULT_SESSION_MODEL,
      streamingProxy,
    }
    recordInitialSyncedInstructions(session, syncedBaseline)
    carryHeldNotices(session, config.resumeConversationId)

    const inputScreen = attachClaudeInputControl(session, cliMod)
    pty.onExit(() => cliMod?.dispose()) // after the queue settled what the CLI never claimed
    noteLaunchedClaudeMode(session, args)
    host.register(session)
    registered = true
    attachClaudeCommandReceipts(session, inputScreen)

    // Auto-answer startup prompts: folder trust (Enter) and the legacy effort pick.
    if (!config.claudePermissionMode || config.claudePermissionMode === 'bypassPermissions')
      attachStartupAutoResponder(session)

    // Wire PTY output → WS with debounce (same pattern as terminal.ts)
    attachOutputDebounce(session)

    // Start JSONL watcher for real-time session log streaming + input counting
    // Pass settingsDir so the watcher only looks in the correct slug directory,
    // not in the entire ~/.claude/projects/ (which would pick up unrelated conversations)
    // When resuming, use epoch 0 so watcher finds the existing JSONL file (its mtime is in the past)
    const watcherStartTime = config.resumeConversationId ? 0 : Date.now()
    attachSessionJsonlWatcher(session, config, watcherStartTime, {
      recordCompactLink: (oldId, newId) => {
        host.recordCompactLink(oldId, newId)
        if (session.launchConfig?.claudePermissionMode) {
          try {
            retainClaudeMode(session, session.launchConfig.claudePermissionMode, newId)
          } catch {
            warnLog('Could not retain Claude permission mode for the compacted conversation')
          }
        }
      },
      onConversationId: (conversationId, separate) => {
        usageRecorder.bind(conversationId)
        // The first persisted turn makes this an ordinary resumable chat; so does /clear.
        if ((separate || session.launchConfig?.pristineClaudeId) && session.launchConfig?.claudePermissionMode) {
          try {
            retainClaudeMode(session, session.launchConfig.claudePermissionMode)
            delete session.launchConfig.pristineClaudeId
          } catch {
            warnLog('Could not retain the selected permission mode on first transcript discovery')
          }
        }
      },
    })

    // Live subscription limits + context fill pushed to the chat (statusLine).
    session.statusLineWatcher = watchSessionStatusLine(session, path.join(settingsDir, '.claude'))

    wireInteractiveLifecycle(launch, session)
    lifecycleLog('session_create', {
      sessionId,
      isSubAgent: Boolean(session.isSubAgent),
      resumeRequested: Boolean(requestedResumeId),
      resumeConversationId: requestedResumeId,
      // Chain tip actually passed to --resume when it differs from the request.
      resolvedConversationId:
        config.resumeConversationId && config.resumeConversationId !== requestedResumeId
          ? config.resumeConversationId
          : undefined,
      resumeNotFound,
      settingsDirFound: settingsDirSource === 'found' || settingsDirSource === 'reuse',
      settingsDirSource,
    })
    debugLog('PTY session created', { sessionId, pid: pty.pid })

    return session
  } catch (err) {
    if (registered) throw err // Registered resources belong to createSession's failure cleanup.
    pty?.kill()
    cliMod?.dispose()
    removeCliSettings()
    // Until registration, the launcher owns every resource, including failures
    // before spawn and cancellation between the PTY return and registration.
    if (streamingProxy) {
      void streamingProxy.stop().catch(() => {
        /* swallow */
      })
    }
    if (launch.ownsSettingsDir) host.cleanupSessionDir(settingsDir)
    throw err
  }
}
