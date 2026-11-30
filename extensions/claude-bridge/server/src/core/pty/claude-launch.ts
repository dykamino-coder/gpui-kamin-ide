// ============================================================================
// Claude engine driver: Claude Code CLI in a PTY.
//
// Everything that starts the CLI lives here: the resumed chat's model and
// effort, its permission mode, the per-session settings and CLAUDE.md, synced
// user data, the environment, the live streaming proxy, the CLI mod transport,
// the spawn itself and what watches the running CLI (JSONL, status line, exit).
// The CLI writes its own transcript, so a resumed segment's transcript is
// restored from the archive and repaired here before the CLI reads it.
// ============================================================================

import { randomUUID } from 'crypto'
import fs from 'fs'
import path from 'path'
import { forgetClaudeMode, publishClaudePermissions, restoredClaudeMode, retainClaudeMode } from './claude-permissions'
import { createProxyUsageRecorder } from '../stats/proxy-usage'
import { devCli, waitForDevCliStartup } from './dev-cli'
import { mcpIdentity } from './mcp-tasks'
import { ResumeNotFoundError } from './session-resume-not-found'
import type { PtySession } from './types'
import { DEFAULT_SESSION_MODEL } from '../config'
import { eventBus } from '../events/bus'
import { debugLog, warnLog, infoLog } from '../logging'
import { lifecycleLog } from '../logging/lifecycle'
import { attachSessionJsonlWatcher } from './session-jsonl-wiring'
import { ensureSegmentTranscript } from '../conversation/conversation'
import { sendToClient, attachStartupAutoResponder, attachOutputDebounce } from './session-io'
import { HOOK_RELAY_TOKEN_ENV } from '../hooks'
import { buildSessionEnv as buildEnv, modelForResume } from './session-env'
import { watchSessionStatusLine } from './session-statusline'
import { buildSessionClaudeArgs } from './session-plugin-args'
import { writeSessionSettings, writeSessionClaudeMd, applySyncData } from './session-settings'
import { modelForResumeWithSelection } from './model-selection'
import { effortForResume } from './effort-selection'
import { repairTranscriptForResume, lastModelEntryForResume } from './session-resume-helpers'
import { startNativeMitm } from '../proxy/native-mitm'
import { buildCliCaBundle } from '../proxy/outbound-tls'
import { getStreamingSettings } from '../proxy/streaming-settings'
import { withSyncSnapshotLock } from '../sync/lock'
import { createCliModTransport, CLI_MOD_PLUGIN } from './cli-mod-transport'
import { CliHandlerConditions, hasCliHandlerConditions } from '../hooks/cli-handler-conditions'
import { BASH_HOME_ENV } from '../hooks/hook-environment'
import { SessionCliControl } from './session-cli-control'
import type { EngineDriver, EngineLaunch } from './engine-driver'

/** Claude Code's `--effort` scale (live-switch.ts EFFORT_LEVELS). */
const CLAUDE_EFFORTS: ReadonlySet<string> = new Set(['low', 'medium', 'high', 'xhigh', 'max'])

export const claudeDriver: EngineDriver = {
  id: 'claude',
  resume: 'native',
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
  // A codex-only level such as `minimal` has no Claude `--effort`: Claude
  // starts on its default then.
  switchEffort: (effort) => (CLAUDE_EFFORTS.has(effort) ? effort : undefined),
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

let nodePtyModule: Promise<typeof import('node-pty')> | undefined

/** Spawn `claude` CLI with per-session settings.json containing MCP config. */
async function launchClaude(launch: EngineLaunch): Promise<PtySession> {
  const { ws, userName, tokenId, config, sessionId, settingsDir, host, signal } = launch
  const { settingsDirSource, requestedResumeId, resumeNotFound } = launch
  const developmentCli = devCli()
  if (developmentCli?.startupDelay) await waitForDevCliStartup(developmentCli, signal)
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
  fs.mkdirSync(settingsDir, { recursive: true })
  const mcpEndpoint = await mcpIdentity(tokenId, settingsDir)
  const cliSettings = writeSessionSettings(sessionId, settingsDir, mcpToken, config.cwd, config.bearerHash, mcpEndpoint)

  // Правила нужны и сессии без выбранной папки; cwd передаётся в динамическом промпте.
  const userCwd = config.cwd
  writeSessionClaudeMd(settingsDir, config.host)

  // Apply per-token synced data (skills, agents, CLAUDE.md, project files)
  if (config.bearerHash) {
    await withSyncSnapshotLock(config.bearerHash, () => {
      signal?.throwIfAborted()
      applySyncData(settingsDir, config.bearerHash!, userCwd)
    })
  }

  signal?.throwIfAborted()
  debugLog('Creating PTY session', { sessionId, userName, cwd: config.cwd })

  // Dynamic import — node-pty is a native module
  const nodePty = await (nodePtyModule ??= import('node-pty'))
  signal?.throwIfAborted()

  const env = buildEnv(sessionId, userName)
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
  let streamingProxy: { port: number; caCertPath: string; stop: () => Promise<void>; interrupt: () => void } | undefined
  const usageRecorder = createProxyUsageRecorder({ tokenId, userName }, (err) =>
    warnLog('Proxy usage accounting failed', { error: String(err) }),
  )
  if (config.resumeConversationId) usageRecorder.bind(config.resumeConversationId)
  try {
    const settings = await getStreamingSettings(tokenId)
    if (settings.enabled && !developmentCli) {
      // Chain through any pre-existing corporate proxy. Priority:
      //   1. Bridge's own dashboard settings (DuckDB) — set via the UI's
      //      Network/Proxy panel. These are the values users actually
      //      configure on prod ("сохранил в Settings").
      //   2. Process env (HTTPS_PROXY etc) — for docker-compose-style setups.
      // Without this look-up, MITM tls.connect goes direct to api.anthropic.com
      // from inside a corp network → ECONNRESET / TLS RST.
      const { getSetting } = await import('../config/settings')
      const upstream =
        getSetting('httpsProxy') ||
        getSetting('httpProxy') ||
        process.env.https_proxy ||
        process.env.HTTPS_PROXY ||
        process.env.http_proxy ||
        process.env.HTTP_PROXY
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
      const proxy = await startNativeMitm({
        ptySessionId: sessionId,
        onUsage: usageRecorder.record,
        cliConversationId: config.resumeConversationId ?? undefined,
        upstreamProxyUrl: upstream && !upstream.startsWith('http://127.0.0.1') ? upstream : undefined,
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
      })
      streamingProxy = proxy
      env.HTTPS_PROXY = `http://127.0.0.1:${proxy.port}`
      env.HTTP_PROXY = `http://127.0.0.1:${proxy.port}`
      env.https_proxy = env.HTTPS_PROXY
      env.http_proxy = env.HTTP_PROXY
      env.NODE_EXTRA_CA_CERTS = buildCliCaBundle(proxy.caCertPath, env.NODE_EXTRA_CA_CERTS)
      env.CLAUDE_CODE_PROXY_RESOLVES_HOSTS = '1'
      // KEEP NO_PROXY=127.0.0.1,localhost,::1 (set by injectProxyEnv) so the
      // CLI's MCP / OTLP calls to our bridge HTTP server don't loop through
      // the streaming proxy. api.anthropic.com is NOT in NO_PROXY so it
      // still routes through us.
      const lo = '127.0.0.1,localhost,::1'
      const parts = [env.NO_PROXY, env.no_proxy, lo].filter(Boolean)
      const merged = [
        ...new Set(
          parts
            .join(',')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        ),
      ].join(',')
      env.NO_PROXY = merged
      env.no_proxy = merged
      infoLog('[streaming] proxy started', { sessionId, port: proxy.port, upstream: upstream || 'direct' })
    } else {
      infoLog('[streaming] disabled for token (skipping proxy)', { sessionId, tokenId })
    }
  } catch (err) {
    warnLog('[streaming] proxy failed to start (CLI continues without live capture)', { sessionId, error: String(err) })
  }

  if (signal?.aborted) {
    if (streamingProxy) await streamingProxy.stop().catch(() => {})
    signal.throwIfAborted()
  }

  // ALWAYS use settingsDir as cwd on the server.
  // User's real path (config.cwd) is written to CLAUDE.md for context only.
  // Actual file operations go through MCP → Electron → user's machine.
  const cwd = settingsDir

  // On Windows, node-pty needs .cmd extension for npm global binaries
  const claudeCmd = developmentCli?.command ?? (process.platform === 'win32' ? 'claude.cmd' : 'claude')

  // У каждого CLI свой неизменяемый файл: общий settingsDir может получить
  // другой resume, пока этот процесс ещё читает настройки. Файл вместо JSON
  // в argv также позволяет передавать большие пользовательские hooks.
  const cliSettingsFile = path.join(settingsDir, `.bridge-hooks-${sessionId}.json`)
  const removeCliSettings = () => {
    try {
      fs.unlinkSync(cliSettingsFile)
    } catch {
      // Каталог уже мог быть удалён при cleanup сессии.
    }
  }
  let pty: ReturnType<typeof import('node-pty').spawn>
  const cliMod = await createCliModTransport(sessionId, {
    command: claudeCmd,
    prefix: developmentCli?.prefix ?? [],
    env,
  })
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
  try {
    fs.writeFileSync(cliSettingsFile, cliSettings, { mode: 0o600, flag: 'wx' })
    const args = buildSessionClaudeArgs(config, settingsDir, cliSettingsFile)
    if (cliMod) args.push('--plugin-dir', cliMod.hookConditions ? cliMod.conditionsPlugin() : CLI_MOD_PLUGIN)
    pty = nodePty.spawn(claudeCmd, [...(developmentCli?.prefix ?? []), ...args], {
      name: 'xterm-256color',
      cols: config.cols ?? 120,
      rows: config.rows ?? 40,
      cwd,
      env,
    })
    pty.onExit(removeCliSettings)
    pty.onExit(() => cliMod?.dispose())
  } catch (err) {
    cliMod?.dispose()
    removeCliSettings()
    // Spawn failed (claude binary missing, cwd gone, EAGAIN). The streaming
    // proxy was started above and would otherwise leak its listening socket +
    // dispatcher; a freshly-created settingsDir would leak too. Clean both up
    // before propagating so a spawn failure can't accrete zombie proxies/dirs.
    if (streamingProxy) {
      void streamingProxy.stop().catch(() => {
        /* swallow */
      })
    }
    if (!config.reuseSettingsDir) host.cleanupSessionDir(settingsDir)
    throw err
  }

  const session: PtySession = {
    id: sessionId,
    pty,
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
    cliConversationId: config.resumeConversationId || null,
    isSubAgent: config.isSubAgent || false,
    parentSessionId: config.parentSessionId || null,
    childSessions: [],
    pendingElicitations: new Map(),
    sessionTitle: null,
    isRestarting: false,
    effort: config.effort || 'high',
    model: config.model || DEFAULT_SESSION_MODEL,
    streamingProxy,
    bearerHash: config.bearerHash,
    streamProtocol: config.protocolVersion ?? 0,
    resumeNotFound,
    ...(config.conversation ? { conversation: config.conversation } : {}),
    launchConfig: { ...config, carryRegistrations: undefined },
  }

  new SessionCliControl(session, cliMod, () => publishClaudePermissions(session))
  host.register(session)

  // Auto-answer interactive startup prompts:
  // 1. "Yes, I trust this folder" (Enter to confirm — option 1 is default)
  // 2. Effort level selection (legacy startup prompt; IS_DEMO=1 skips it)
  if (!config.claudePermissionMode) attachStartupAutoResponder(session)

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
    onConversationId: (conversationId) => {
      usageRecorder.bind(conversationId)
      if (session.launchConfig?.pristineClaudeId && session.launchConfig.claudePermissionMode) {
        // The first persisted turn makes this an ordinary resumable chat.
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

  // PTY exit handler
  pty.onExit(({ exitCode }: { exitCode: number }) => {
    // Skip exit handling during effort-change restart
    if (session.isRestarting) {
      lifecycleLog('pty_exit', { sessionId, exitCode, suppressed: true })
      debugLog('PTY exited during restart (suppressed)', { sessionId, exitCode })
      return
    }
    lifecycleLog('pty_exit', { sessionId, exitCode, suppressed: false })
    debugLog('PTY exited', { sessionId, exitCode })
    session.state = 'exited'
    // A hibernating chat stays open in the client: it is woken, not ended.
    if (!session.hibernating) sendToClient(session.ws, { type: 'session:exit', code: exitCode, sessionId })
    // Also closes an open teardown window: once the CLI is gone its SessionEnd
    // can no longer arrive, so there is nothing left to keep the relay alive.
    host.finalizeExit(sessionId, exitCode)
  })

  eventBus.emit('session:created', {
    sessionId,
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
}
