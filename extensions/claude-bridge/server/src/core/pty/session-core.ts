// ============================================================================
// PTY Session Manager core — spawns and manages Claude CLI sessions
// ============================================================================

import { forgetClaudeMode, publishClaudePermissions, restoredClaudeMode, retainClaudeMode } from './claude-permissions'
import { createProxyUsageRecorder } from '../stats/proxy-usage'
import { devCli, waitForDevCliStartup } from './dev-cli'
import { mcpIdentity, startMcpTaskDelivery } from './mcp-tasks'
import { randomUUID } from 'crypto'
import fs from 'fs'
import { ResumeNotFoundError } from './session-resume-not-found'
import os from 'os'
import path from 'path'
import type { WebSocket as WS } from 'ws'
import type { PtySession, SessionConfig } from './types'
import { DEFAULT_SESSION_MODEL } from '../config'
import { eventBus } from '../events/bus'
import { makeRoomForOneMore } from './session-hibernation'
import { debugLog, warnLog, infoLog } from '../logging'
import { forgetDigest } from '../engine/transcript-digest'
import { lifecycleLog, type DestroyReason } from '../logging/lifecycle'
import { attachSessionJsonlWatcher } from './session-jsonl-wiring'
import { codexTranscriptPath, createCodexSession, transcriptEngine } from './session-codex'
import { codexRuntime } from '../codex/codex-runtime'
import { activeSegment, loadManifest, saveManifest } from '../conversation/manifest'
import {
  archiveConversation,
  commitSwitch,
  deleteConversationFiles,
  ensureSegmentTranscript,
  planSwitch,
  restartSegmentFresh,
} from '../conversation/conversation'
import type { AgentEngineId } from '../../shared/agent-events'
import { engineOrLegacy, UnknownEngineError } from '../engine/engines'
import {
  sendToClient,
  writeInputToSession,
  submitTextToSession,
  resizeSessionTerminal,
  attachStartupAutoResponder,
  attachOutputDebounce,
  clearInputThrottle,
} from './session-io'
import { clearSessionInputState, notifySessionAttachmentChanged } from './session-input-coordinator'
import { clearSession as clearHookSession, cancelSessionLocalExecs, HOOK_RELAY_TOKEN_ENV } from '../hooks'
import { buildSessionEnv as buildEnv, modelForResume } from './session-env'
import { resendSessionUsage, watchSessionStatusLine } from './session-statusline'
import { buildSessionClaudeArgs } from './session-plugin-args'
import { forgetEffortChange } from './effort-note'
import {
  SESSIONS_BASE,
  sanitizeDirName,
  writeSessionSettings,
  writeSessionClaudeMd,
  applySyncData,
} from './session-settings'
import { archiveTranscriptForSession, dropArchivedTranscript, readArchiveMeta } from './transcript-archive'
import { forgetModelSelection, modelForResumeWithSelection } from './model-selection'
import { effortForResume, forgetEffortSelection, rememberEffortSelection } from './effort-selection'
import {
  findOrRecreateSettingsDir,
  xbasename,
  repairTranscriptForResume,
  resolveNewestInChain,
  lastModelEntryForResume,
} from './session-resume-helpers'
import {
  pendingMcpCalls,
  sendMcpCall as sendMcpCallToSession,
  rejectAllPending,
  rejectPendingForSession,
  resendUndeliveredMcpCalls,
} from './session-mcp-call'
import { startNativeMitm } from '../proxy/native-mitm'
import { buildCliCaBundle } from '../proxy/outbound-tls'
import { getStreamingSettings } from '../proxy/streaming-settings'
import { SessionAdmission } from './session-admission'
import { withSyncSnapshotLock } from '../sync/lock'
import { closeToolNotificationStream } from './mcp-tool-notify'
import { createCliModTransport, CLI_MOD_PLUGIN } from './cli-mod-transport'
import { CliHandlerConditions, hasCliHandlerConditions } from '../hooks/cli-handler-conditions'
import { BASH_HOME_ENV } from '../hooks/hook-environment'
import { SessionCliControl, sessionCliControl } from './session-cli-control'
import type { CarriedSubmission } from './cli-submissions'

// Re-export the per-session MCP-call helpers so callers that historically
// imported them from session-core/session-manager keep working.
export { handleMcpResponse, handleMcpDenied } from './session-mcp-call'

// Re-export `sendToClient` for other modules in this package that pulled it
// from session-manager historically.
export { sendToClient }

// ---------------------------------------------------------------------------
// State (shared across this package)
// ---------------------------------------------------------------------------

export const sessions = new Map<string, PtySession>()

// Global backstop across ALL users. Core admission also enforces the per-token
// cap across cold create and resume. N users could otherwise
// multiply PTY processes + proxy ports + fs watchers + undici pools until the
// box ran out of PIDs / file descriptors. Generous so it only trips under
// genuine overload, never in normal single-user desktop use. Overridable.
const GLOBAL_MAX_SESSIONS = Number(process.env.BRIDGE_MAX_SESSIONS) || 200
let nodePtyModule: Promise<typeof import('node-pty')> | undefined
const admission = new SessionAdmission(() => sessions.size, countUserSessions, GLOBAL_MAX_SESSIONS)

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Create a new PTY session bound to a WebSocket client.
 * Spawns `claude` CLI with per-session settings.json containing MCP config.
 */
export async function createSession(
  ws: WS,
  userName: string,
  tokenId: string,
  config: SessionConfig = {},
  signal?: AbortSignal,
): Promise<PtySession> {
  // Over the running-CLI bound: the least recently used idle chat sleeps first.
  if (!config.isSubAgent) makeRoomForOneMore()
  const release = admission.reserve(tokenId)
  let registered: PtySession | undefined
  try {
    signal?.throwIfAborted()
    return await createAdmittedSession(
      ws,
      userName,
      tokenId,
      config,
      (session) => {
        registered = session
        release()
      },
      signal,
    )
  } catch (error) {
    if (registered) destroySession(registered.id, 'startup_failed')
    throw error
  } finally {
    release()
  }
}

async function createAdmittedSession(
  ws: WS,
  userName: string,
  tokenId: string,
  config: SessionConfig,
  registered: (session: PtySession) => void,
  signal?: AbortSignal,
): Promise<PtySession> {
  const developmentCli = devCli()
  if (developmentCli?.startupDelay) await waitForDevCliStartup(developmentCli, signal)
  const sessionId = randomUUID()
  const mcpToken = randomUUID() // per-session secret for MCP endpoint auth
  // INC-2026-0070: the identity the client asked for, before chain-following
  // or a not-found fallback rewrites config.resumeConversationId.
  const requestedResumeId = config.resumeConversationId

  // Клиент мог принести УСТАРЕВШИЙ conversationId (авто-compact сменил файл,
  // пока клиент был отключён — уведомление ушло в закрытый сокет). Резюм
  // старого id воскрешал скомпакченный файл, и чат «откатывался». Идём по
  // персист-цепочке компактов до свежайшего id.
  if (config.resumeConversationId) {
    const tip = followCompactLinks(config.resumeConversationId)
    if (tip !== config.resumeConversationId) {
      infoLog('Resume: following compact chain', { requested: config.resumeConversationId, tip })
      config.resumeConversationId = tip
    }
  }

  // Reuse existing settingsDir when restarting (model/effort change with --resume).
  // This preserves the same project slug so Claude CLI can find the JSONL file.
  let settingsDir: string
  let resumeNotFound = false
  let settingsDirSource: 'found' | 'fresh' | 'fresh_not_found' | 'reuse' = 'fresh'
  if (config.reuseSettingsDir) {
    settingsDir = config.reuseSettingsDir
    settingsDirSource = 'reuse'
    // Same repair as the find-path below — the restart path used to skip it,
    // so a transcript corrupted mid-turn kept 400-ing after model/effort change.
    if (config.resumeConversationId) {
      await repairTranscriptForResume(settingsDir, config.resumeConversationId)
    }
  } else if (config.resumeConversationId) {
    // Resume from UI: find or recreate the settingsDir whose slug matches
    // the one in ~/.claude/projects/ containing <conversationId>.jsonl.
    const found = await findOrRecreateSettingsDir(config.resumeConversationId, tokenId)
    if (found) {
      settingsDir = found
      settingsDirSource = 'found'
      debugLog('Resume: using settingsDir for conversationId', {
        settingsDir,
        conversationId: config.resumeConversationId,
      })
    } else {
      if (config.noSpawnOnNotFound) throw new ResumeNotFoundError()
      // Legacy clients require a fresh session response.
      // The conversation JSONL exists in NO slug dir — it's gone (expired /
      // deleted / never on this server / different machine). Passing
      // `--resume <id>` here makes the CLI exit code 1 ("No conversation found"),
      // the client reconnects and re-resumes the SAME ghost id, and it blinks
      // forever (Reconnecting…). Start a FRESH session instead: drop the resume
      // so no `--resume` is passed. The new session mints a new conversationId,
      // the JSONL watcher reports it via `session:conversation-id`, and the
      // client adopts it — the loop can't recur.
      const folderSuffix = config.cwd ? '-' + sanitizeDirName(config.cwd) : ''
      settingsDir = path.join(SESSIONS_BASE, tokenId + folderSuffix, sessionId)
      warnLog('Resume: conversation not found anywhere — starting a FRESH session', {
        conversationId: config.resumeConversationId,
      })
      config.resumeConversationId = undefined
      resumeNotFound = true
      settingsDirSource = 'fresh_not_found'
    }
  } else {
    // Each session gets its own unique directory to avoid JSONL cross-talk.
    const folderSuffix = config.cwd ? '-' + sanitizeDirName(config.cwd) : ''
    settingsDir = path.join(SESSIONS_BASE, tokenId + folderSuffix, sessionId)
  }

  // Финальная страховка резюма: даже с целой картой compact-links выбранный id
  // мог отстать от реального tip цепочки (watcher остановлен до смерти CLI,
  // гонка записи карты, двойной писатель). CLI с отставшим id форкает файл от
  // старой точки — «после перезагрузки пропал кусок чата и консоли». Резюмим
  // самый свежий файл цепочки — ровно тот, что будет тейлить watcher.
  if (config.resumeConversationId) {
    const newest = await resolveNewestInChain(settingsDir, config.resumeConversationId)
    if (newest && newest !== config.resumeConversationId) {
      infoLog('Resume: newer file in chain — resuming tip', { requested: config.resumeConversationId, tip: newest })
      recordCompactLink(config.resumeConversationId, newest) // самолечение карты
      config.resumeConversationId = newest
      await repairTranscriptForResume(settingsDir, newest) // ремонт по ФИНАЛЬНОМУ id
    }
  }

  // A conversation that spans engines (conversation/manifest.ts): the client
  // holds the logical id, whose settings directory has the manifest. The
  // engine runs the active segment, in that segment's own directory.
  // An engine switch starts the new segment's session before the
  // conversation moves to it: its own fresh directory, no manifest lookup.
  const manifest = config.segmentStart
    ? null
    : config.conversation
      ? loadManifest(config.conversation.dir)
      : config.resumeConversationId
        ? loadManifest(settingsDir)
        : null
  if (config.segmentStart) {
    settingsDir = config.segmentStart.settingsDir
    fs.mkdirSync(settingsDir, { recursive: true })
    config.resumeConversationId = undefined
    resumeNotFound = false
    settingsDirSource = 'fresh'
  }
  if (manifest) {
    let segment = activeSegment(manifest)
    config.conversation = { id: manifest.id, dir: manifest.dir }
    // A swept Claude transcript comes back from the archive; without one the
    // segment continues in a new session that gets the whole conversation.
    if (segment.nativeId && segment.engine === 'claude' && !(await ensureSegmentTranscript(segment))) {
      if (config.claudePermissionMode && config.noSpawnOnNotFound) throw new ResumeNotFoundError()
      segment = await restartSegmentFresh(manifest)
    }
    settingsDir = segment.settingsDir
    fs.mkdirSync(settingsDir, { recursive: true })
    config.resumeConversationId = segment.nativeId ?? undefined
    config.engine = segment.engine
    if (!segment.nativeId && !config.model && segment.model) config.model = segment.model
    if (segment.nativeId && segment.engine === 'claude') await repairTranscriptForResume(settingsDir, segment.nativeId)
    resumeNotFound = false
    settingsDirSource = 'reuse'
  }

  // A chat keeps its engine for life: an existing transcript decides, the
  // client's hint only applies to a conversation this server does not have.
  // A multi-engine conversation runs the engine of its active segment; an
  // engine this server does not run is refused, not run as Claude.
  const engine: AgentEngineId =
    (manifest ? engineOrLegacy(activeSegment(manifest).engine) : null) ??
    (config.resumeConversationId ? resumedEngine(settingsDir, config.resumeConversationId) : null) ??
    engineOrLegacy(config.engine)
  if (engine === 'codex') {
    // A conversation's codex segment never ends in "not found": its history
    // is in the unified log, so a lost thread continues in a new one.
    if (manifest) config.noSpawnOnNotFound = false
    const codex = await createCodexSession(
      ws,
      userName,
      tokenId,
      config,
      { settingsDir, resumeThreadId: config.resumeConversationId, resumeNotFound },
      {
        runtime: codexRuntime(),
        register: (session) => {
          sessions.set(session.id, session)
          startMcpTaskDelivery(() => [...sessions.values()])
          registered(session)
        },
        finalizeExit: (id, exitCode) => finalizeSessionTeardown(id, 'pty-exit', exitCode),
        recordCompactLink,
      },
      signal,
    )
    if (manifest && (codex.resumedOnFreshThread || codex.resumeNotFound)) {
      // The new thread has none of the segment's context: it gets the whole
      // conversation with its first turn, and the client keeps the chat.
      await restartSegmentFresh(manifest)
      codex.resumeNotFound = false
      codex.resumedOnFreshThread = false
    }
    return codex
  }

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
      followCompactLinks,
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
    if (!config.reuseSettingsDir) cleanupSessionDir(settingsDir)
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

  sessions.set(sessionId, session)
  new SessionCliControl(session, cliMod, () => publishClaudePermissions(session))
  startMcpTaskDelivery(() => [...sessions.values()])
  registered(session)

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
      recordCompactLink(oldId, newId)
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
    finalizeSessionTeardown(sessionId, 'pty-exit', exitCode)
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

/** Engine of the transcript a resume continues; null when there is none. A
 *  transcript of an engine this server does not run is refused: continuing it
 *  on Claude would hand the chat to the wrong engine. */
function resumedEngine(settingsDir: string, conversationId: string): AgentEngineId | null {
  let engine: ReturnType<typeof transcriptEngine>
  try {
    engine = transcriptEngine(codexTranscriptPath(settingsDir, conversationId))
  } catch {
    return null
  }
  if (engine !== null && typeof engine === 'object') throw new UnknownEngineError(engine.unknown)
  return engine
}

// How long a session survives after its client WS drops without an explicit
// session:end. Killing the CLI the instant the socket closed is what used to
// corrupt conversation JSONL (mid-write kill + instant-reconnect double
// writer) — see task #44.
const DETACH_GRACE_MS = Number(process.env.OCB_DETACH_GRACE_MS || 10 * 60 * 1000)
// After a polite kill signal, how long we give the CLI to flush + exit
// before escalating to SIGKILL.
const KILL_ESCALATE_MS = 3000
/** How long an exiting session stays resolvable for its own SessionEnd relay.
 *  Deliberately short: it only has to outlive the CLI's own exit dispatch, and
 *  SIGKILL escalation plus the PTY exit event normally close it sooner. */
const TEARDOWN_GRACE_MS = 5000

/**
 * Wait for the session's PTY to exit, escalating to SIGKILL after
 * KILL_ESCALATE_MS. Resolves once the process is gone (or after the
 * post-SIGKILL grace) — callers use this to guarantee the old CLI stopped
 * writing its JSONL before a new `--resume` CLI starts on the same file.
 */
function killPtyAndWait(session: PtySession): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false
    const finish = () => {
      if (!settled) {
        settled = true
        clearTimeout(escalate)
        clearTimeout(hardStop)
        resolve()
      }
    }
    const sub = session.pty.onExit(() => {
      sub.dispose()
      finish()
    })
    const escalate = setTimeout(() => {
      try {
        session.pty.kill('SIGKILL')
      } catch {
        /* already gone */
      }
    }, KILL_ESCALATE_MS)
    // SIGKILL cannot be ignored — if onExit still hasn't fired shortly after,
    // the process is gone and node-pty just lost the event; don't hang forever.
    const hardStop = setTimeout(finish, KILL_ESCALATE_MS + 1000)
    try {
      session.pty.kill()
    } catch {
      finish()
    }
  })
}

/**
 * Client WS dropped without an explicit session:end — keep the CLI alive for
 * a grace window awaiting reattach (network blip, app restart). The reaper
 * still covers long-abandoned sessions.
 */
export function detachSession(sessionId: string): void {
  const session = sessions.get(sessionId)
  if (!session) return
  if (session.state !== 'running') {
    destroySession(sessionId, 'detach_not_running')
    return
  }
  if (session.detachGraceTimer) return // already detached

  lifecycleLog('session_detach', { sessionId, graceMs: DETACH_GRACE_MS })
  session.outputDebounce?.reset()
  session.detachedAt = new Date()
  notifySessionAttachmentChanged(session)
  session.detachGraceTimer = setTimeout(() => {
    debugLog('Detach grace expired — destroying session', { sessionId })
    destroySession(sessionId, 'detach_grace')
  }, DETACH_GRACE_MS)
  debugLog('Session detached (client WS closed), awaiting reattach', {
    sessionId,
    graceMs: DETACH_GRACE_MS,
  })
}

/**
 * Bind a fresh client WS to a live session (reattach after a network blip).
 * All send paths read session.ws dynamically, so swapping it is enough for
 * output/jsonl/streaming to follow. Pending elicitation widgets are re-sent,
 * and the CLI gets a resize nudge so its TUI repaints for the new client.
 */
export function reattachSession(session: PtySession, ws: WS): void {
  lifecycleLog('session_reattach', { sessionId: session.id })
  if (session.detachGraceTimer) {
    clearTimeout(session.detachGraceTimer)
    session.detachGraceTimer = null
  }
  session.outputDebounce?.reset()
  session.detachedAt = null
  session.ws = ws
  sessionCliControl(session)?.replay()
  session.agentInput?.replay?.()
  session.lastActivityAt = new Date()
  notifySessionAttachmentChanged(session)
  resendSessionUsage(session)

  for (const [requestId, pe] of session.pendingElicitations) {
    sendToClient(ws, {
      type: 'elicitation:request',
      requestId,
      toolName: pe.toolName,
      message: pe.message,
      requestedSchema: pe.requestedSchema,
    })
  }
  resendUndeliveredMcpCalls(session)

  // Instant console restore: replay the buffered raw PTY output so the new
  // client's xterm reconstructs the CURRENT screen immediately (it parses the
  // escape sequences — alt-screen clears/repaints land on the right final
  // state). Without this the console stayed blank until the resize-nudge below
  // made the CLI repaint — most visible after the bridge-shim hard-reload on WS
  // reconnect, which mounts a fresh empty xterm. The nudge still fires as an
  // authoritative refresh a moment later.
  if (session.outputBuffer.length > 0) {
    sendToClient(ws, { type: 'session:output', data: session.outputBuffer.join('\n') })
  }

  try {
    const { cols, rows } = session.pty
    if (cols > 2) {
      session.pty.resize(cols - 1, rows)
      setTimeout(() => {
        try {
          session.pty.resize(cols, rows)
        } catch {
          /* exited */
        }
      }, 150)
    }
  } catch {
    /* exited */
  }

  debugLog('Session reattached to new client WS', { sessionId: session.id })
}

/**
 * Find a live session for this token that already runs the given
 * conversation — the reattach target for session:resume.
 */
export function findSessionByConversation(tokenId: string, conversationId: string): PtySession | undefined {
  for (const s of sessions.values()) {
    if (s.tokenId !== tokenId || s.state !== 'running') continue
    // Матч и по ПРЕЖНИМ id (авто-compact сменил файл, клиент мог перезапуститься
    // со старым id из metadata — живую сессию нельзя терять: холодный резюм
    // старого id воскрешал скомпакченный файл, «откат чата»).
    if (s.cliConversationId === conversationId || s.conversationAliases?.includes(conversationId)) return s
  }
  return undefined
}

// ── Персист цепочки компактов: old conversationId → new ─────────────────
// Живёт дольше PTY: после смерти сессии холодный резюм по старому id обязан
// дойти до新ейшего файла цепочки.
const COMPACT_LINKS_PATH = path.join(os.homedir(), '.claude', 'open-claude-bridge', 'compact-links.json')
const COMPACT_LINKS_CAP = 500

export function recordCompactLink(oldId: string, newId: string): void {
  try {
    let links: Record<string, string> = {}
    try {
      links = JSON.parse(fs.readFileSync(COMPACT_LINKS_PATH, 'utf-8')) as Record<string, string>
    } catch {
      /* first write */
    }
    links[oldId] = newId
    const keys = Object.keys(links)
    if (keys.length > COMPACT_LINKS_CAP) {
      for (const k of keys.slice(0, keys.length - COMPACT_LINKS_CAP)) delete links[k]
    }
    fs.mkdirSync(path.dirname(COMPACT_LINKS_PATH), { recursive: true })
    // tmp+rename: рестарт приложения резюмит пачку вкладок разом, параллельные
    // read→modify→write затирали рёбра друг друга (потерянное ребро = резюм
    // устаревшего id = дыра в чате). rename атомарен в пределах каталога.
    const tmp = `${COMPACT_LINKS_PATH}.tmp-${process.pid}-${Date.now()}`
    fs.writeFileSync(tmp, JSON.stringify(links))
    fs.renameSync(tmp, COMPACT_LINKS_PATH)
  } catch (err) {
    warnLog('recordCompactLink failed', { err: String(err) })
  }
}

/** Пройти цепочку компактов до свежайшего id (≤10 прыжков, гард циклов). */
export function followCompactLinks(conversationId: string): string {
  try {
    const links = JSON.parse(fs.readFileSync(COMPACT_LINKS_PATH, 'utf-8')) as Record<string, string>
    let current = conversationId
    const seen = new Set<string>([current])
    for (let hop = 0; hop < 10; hop++) {
      const next = links[current]
      if (!next || seen.has(next)) break
      seen.add(next)
      current = next
    }
    return current
  } catch {
    return conversationId
  }
}

/**
 * Destroy a session: kill PTY, clean up temp files.
 */
export function destroySession(sessionId: string, reason: DestroyReason = 'unspecified'): void {
  const session = sessions.get(sessionId)
  if (!session) return
  if (session.teardown) return

  lifecycleLog('session_destroy', {
    sessionId,
    reason,
    ageMs: Date.now() - session.createdAt.getTime(),
    idleMs: Date.now() - session.lastActivityAt.getTime(),
  })
  debugLog('Destroying session', { sessionId })
  if (session.detachGraceTimer) {
    clearTimeout(session.detachGraceTimer)
    session.detachGraceTimer = null
  }
  // The CLI fires SessionEnd on its way out, so the hook registry and the
  // session lookup have to survive the kill: clearing them here is what made
  // that relay call answer `Unknown session`. Instead open a bounded teardown
  // window — normal MCP and hook traffic is already refused (see
  // isSessionTearingDown), only the exiting session's own SessionEnd still
  // resolves, and every path funnels into the single idempotent finalizer.
  session.state = 'exiting'
  session.outputDebounce?.dispose()
  session.teardown = { startedAt: Date.now(), timer: null, finalized: false }
  session.jsonlWatcher?.stop()
  // The exiting CLI must not keep a server→client MCP stream (or a pending
  // tools/list_changed) alive past its session.
  closeToolNotificationStream(sessionId)
  session.statusLineWatcher?.stop()

  // Polite kill first; escalate to SIGKILL if the CLI hasn't exited in time
  // (it flushes its JSONL on the way out — a hard kill here is what used to
  // tear transcripts).
  try {
    session.pty.kill()
  } catch {}
  setTimeout(() => {
    if (session.state !== 'exited') {
      try {
        session.pty.kill('SIGKILL')
      } catch {
        /* already gone */
      }
    }
  }, KILL_ESCALATE_MS)
  // Watcher уже остановлен, а CLI на выходе мог финализировать НОВЫЙ файл
  // цепочки — без этого скана ребро терялось навсегда и следующий резюм шёл
  // по устаревшему id (дыра в чате). Отложенный скан ловит файл после смерти.
  const chainBase = session.cliConversationId
  const chainDir = session.settingsDir
  if (chainBase && chainDir) {
    setTimeout(() => {
      void resolveNewestInChain(chainDir, chainBase)
        .then((tip) => {
          if (tip && tip !== chainBase) {
            infoLog('Post-kill chain scan: recording missed edge', { from: chainBase, tip })
            recordCompactLink(chainBase, tip)
          }
        })
        .catch(() => {
          /* best-effort */
        })
    }, KILL_ESCALATE_MS + 2000)
  }
  // Backstop: a CLI that never fires SessionEnd (no hook, or it died first)
  // must not leave the registration alive.
  session.teardown.timer = setTimeout(() => finalizeTeardownFor(session, 'timeout', -1), TEARDOWN_GRACE_MS)
}

/** A closed stand-in for the client socket of a hibernating session: late
 *  sends from the exiting CLI (activity, receipts, MCP rejections) carry the
 *  old session id and must not reach the chat that is about to be woken. */
const HIBERNATED_WS = { readyState: 3, bufferedAmount: 0, send() {}, close() {}, terminate() {} } as unknown as WS

/**
 * Stop an idle session's CLI on purpose. The teardown is the ordinary one
 * (transcript archived, MCP endpoint and hooks released), but the client is
 * neither told the session exited nor detached: the WS layer keeps the chat
 * and respawns it with `--resume` on the next message. Resolves once the
 * session is finalized, so a wake never runs two writers on one transcript.
 */
export function hibernateSession(sessionId: string): Promise<void> {
  const session = sessions.get(sessionId)
  if (!session || session.teardown) return Promise.resolve()
  session.hibernating = true
  session.ws = HIBERNATED_WS
  const done = new Promise<void>((resolve) => {
    const off = eventBus.on('session:destroyed', (event) => {
      const data = (event?.data ?? event) as { sessionId?: string }
      if (data?.sessionId !== sessionId) return
      off()
      resolve()
    })
  })
  destroySession(sessionId, 'hibernate')
  return done
}

/** True between `destroySession()` and the finalizer. Callers use it to refuse
 *  work an exiting session must no longer accept. */
export function isSessionTearingDown(sessionId: string): boolean {
  return Boolean(sessions.get(sessionId)?.teardown)
}

/** Close the teardown window. Idempotent, and bound to the session instance:
 *  a session id that got reused after cleanup can never be torn down by a
 *  finalizer scheduled for its predecessor. */
export function finalizeSessionTeardown(
  sessionId: string,
  reason: 'session-end' | 'pty-exit' | 'timeout',
  exitCode: number,
): void {
  const session = sessions.get(sessionId)
  if (!session) return
  // Only a real PTY exit may end a session nobody is tearing down. The CLI also
  // fires SessionEnd while it keeps running (`/clear`, in-session `/resume`);
  // finalizing on that rejected the live CLI's in-flight tools with
  // `Session destroyed` and unregistered its MCP endpoint (INC-2026-0093).
  if (reason !== 'pty-exit' && !session.teardown) return
  finalizeTeardownFor(session, reason, exitCode)
}

/** Instance-bound half of the finalizer. Everything scheduled ahead of time
 *  goes through here: a timer armed for one session must never tear down a
 *  later session that happens to carry the same id. */
function finalizeTeardownFor(
  session: PtySession,
  reason: 'session-end' | 'pty-exit' | 'timeout',
  exitCode: number,
): void {
  const sessionId = session.id
  if (sessions.get(sessionId) !== session) return
  const teardown = session.teardown
  if (teardown) {
    if (teardown.finalized) return
    teardown.finalized = true
    if (teardown.timer) {
      clearTimeout(teardown.timer)
      teardown.timer = null
    }
    debugLog('Session teardown finalized', { sessionId, reason, waitedMs: Date.now() - teardown.startedAt })
  }
  lifecycleLog('session_finalize', {
    sessionId,
    reason,
    exitCode,
    waitedMs: teardown ? Date.now() - teardown.startedAt : 0,
  })
  // Снимок расшифровки на выходе: беседу, которую больше не открывали, путь
  // резюма не скопировал бы никогда, и уборка CLI унесла бы её вместе с
  // возможностью резюма (INC-2026-0054).
  if (session.conversation) {
    void archiveConversation(session.conversation).catch(() => {})
  } else if (session.cliConversationId) {
    void archiveTranscriptForSession(session.settingsDir, session.cliConversationId)
  }
  cancelSessionLocalExecs(sessionId)
  clearHookSession(sessionId)
  cleanupSession(sessionId)
  eventBus.emit('session:destroyed', {
    sessionId,
    tokenId: session.tokenId,
    userName: session.userName,
    exitCode,
  })
}

/**
 * Restart a session with a new effort level.
 * Kills the current PTY (suppressing exit events) and creates a new session
 * that resumes the same conversation with --resume + --effort.
 */
export async function restartWithEffort(
  sessionId: string,
  effort: string,
  ws: WS,
  userName: string,
  tokenId: string,
): Promise<PtySession> {
  const session = sessions.get(sessionId)
  if (!session) throw new Error('Session not found')
  if (!session.cliConversationId) throw new Error('No conversationId — cannot resume')

  const conversationId = session.cliConversationId
  const cwd = session.cwd
  const preservedModel = session.model
  const oldSettingsDir = session.settingsDir

  debugLog('Restarting session with new effort', { sessionId, effort, conversationId })
  // Later respawns would otherwise fall back to the older transcript level.
  rememberEffortSelection(conversationId, effort)

  // Mark as restarting so onExit handler doesn't send session:exit
  session.isRestarting = true
  // The respawned CLI's system prompt names the current effort.
  forgetEffortChange(session)
  session.outputDebounce?.dispose()

  // Stop JSONL watcher before killing PTY
  session.jsonlWatcher?.stop()
  session.statusLineWatcher?.stop()

  // Tear down streaming proxy before respawn — new session will start its own.
  if (session.streamingProxy) {
    void session.streamingProxy.stop().catch(() => {})
    session.streamingProxy = undefined
  }

  // Kill current PTY and WAIT for it to exit — spawning the new --resume CLI
  // while the old one is still flushing used to interleave two writers on
  // the same conversation JSONL (chain forks / torn lines).
  await killPtyAndWait(session)
  // The CLI flushed its transcript on the way out: copy the rest (conversations).
  session.segmentPump?.stop()

  // Reject the OLD session's in-flight MCP calls before we drop it — the restart
  // path skips cleanupSession() (isRestarting suppresses onExit), so without this
  // an interactive tool call pending at model/effort-change time would leak in the
  // shared pendingMcpCalls map forever.
  rejectPendingForSession(sessionId, 'Session restarting')
  // The respawned CLI gets a new session id and its own MCP stream; the old
  // id's stream and pending tools/list_changed flag go with it.
  closeToolNotificationStream(sessionId)
  // Remove from sessions map (without broadcasting exit events)
  sessions.delete(sessionId)

  // Create new session with resume + effort, reusing settingsDir so CLI finds JSONL
  return createSession(ws, userName, tokenId, {
    cwd,
    cols: 120,
    rows: 40,
    resumeConversationId: conversationId,
    effort,
    model: preservedModel || undefined,
    reuseSettingsDir: oldSettingsDir,
    // A conversation's segment restarts as itself (resolved from the manifest).
    ...(session.conversation ? { conversation: session.conversation } : {}),
    bearerHash: session.bearerHash,
    host: session.host,
    // The client registered its MCP tools once, at create; a respawn keeps them.
    carryRegistrations: session,
  })
}

/**
 * Restart a session with a new model.
 * Same pattern as restartWithEffort: kills PTY, creates new session with --resume + --model.
 */
export async function restartWithModel(
  sessionId: string,
  model: string,
  ws: WS,
  userName: string,
  tokenId: string,
): Promise<PtySession> {
  const session = sessions.get(sessionId)
  if (!session) throw new Error('Session not found')
  if (!session.cliConversationId) throw new Error('No conversationId — cannot resume')

  const conversationId = session.cliConversationId
  const cwd = session.cwd
  const preservedEffort = session.effort
  const oldSettingsDir = session.settingsDir

  debugLog('Restarting session with new model', { sessionId, model, conversationId })

  // Mark as restarting so onExit handler doesn't send session:exit
  session.isRestarting = true
  // The respawned CLI's system prompt names the current effort.
  forgetEffortChange(session)
  session.outputDebounce?.dispose()

  // Stop JSONL watcher before killing PTY
  session.jsonlWatcher?.stop()
  session.statusLineWatcher?.stop()

  // Tear down streaming proxy before respawn — new session will start its own.
  if (session.streamingProxy) {
    void session.streamingProxy.stop().catch(() => {})
    session.streamingProxy = undefined
  }

  // Kill current PTY and WAIT for it to exit — same double-writer guard as
  // restartWithEffort.
  await killPtyAndWait(session)
  // The CLI flushed its transcript on the way out: copy the rest (conversations).
  session.segmentPump?.stop()

  // Reject the OLD session's in-flight MCP calls before we drop it — the restart
  // path skips cleanupSession() (isRestarting suppresses onExit), so without this
  // an interactive tool call pending at model/effort-change time would leak in the
  // shared pendingMcpCalls map forever.
  rejectPendingForSession(sessionId, 'Session restarting')
  // Same as restartWithEffort: the old id's MCP stream and pending flag end here.
  closeToolNotificationStream(sessionId)
  // Remove from sessions map (without broadcasting exit events)
  sessions.delete(sessionId)
  // The segment runs the new model from now on (resume and later switches).
  const manifest = session.conversation ? loadManifest(session.conversation.dir) : null
  if (manifest) {
    activeSegment(manifest).model = model
    saveManifest(manifest)
  }

  // Create new session with resume + model, reusing settingsDir so CLI finds JSONL
  return createSession(ws, userName, tokenId, {
    cwd,
    cols: 120,
    rows: 40,
    resumeConversationId: conversationId,
    model,
    effort: preservedEffort || undefined,
    reuseSettingsDir: oldSettingsDir,
    // A conversation's segment restarts as itself (resolved from the manifest).
    ...(session.conversation ? { conversation: session.conversation } : {}),
    bearerHash: session.bearerHash,
    host: session.host,
    // The client registered its MCP tools once, at create; a respawn keeps them.
    carryRegistrations: session,
  })
}

export interface EngineSwitchResult {
  session: PtySession
  /** Milliseconds: preparing the conversation (files only, no model call),
   *  starting the joining engine, and stopping the leaving one (in parallel
   *  with the next turn, after the switch is reported). */
  timings: { prepareMs: number; startMs: number }
  /** History the joining engine gets with its first turn (UTF-8 bytes). */
  contextBytes: number
  /** The leaving CLI's queue: `moved` goes to the joining engine, `returned`
   *  back to the user (CliSubmissions.retire). */
  carried: { moved: CarriedSubmission[]; returned: CarriedSubmission[] }
}

/** Stop a session the engine switch replaced. Its transcript is copied up to
 *  the end first; what the dying CLI still writes reaches the unified log
 *  through the pump's last copy (the log skips entries it already has). */
async function retireSwitchedSession(old: PtySession): Promise<void> {
  const t0 = performance.now()
  try {
    await killPtyAndWait(old)
  } finally {
    old.segmentPump?.stop()
    if (old.conversation) void archiveConversation(old.conversation).catch(() => {})
    else if (old.cliConversationId) void archiveTranscriptForSession(old.settingsDir, old.cliConversationId)
    debugLog('Switched-away engine stopped', { sessionId: old.id, ms: Math.round(performance.now() - t0) })
  }
}

/** The chat's effort as the joining engine takes it. Both engines read the
 *  selector's levels (codex maps `max` to `xhigh`); a codex-only level such as
 *  `minimal` has no Claude `--effort`, so Claude starts on its default then. */
export function switchedEffort(effort: string | null | undefined, engine: AgentEngineId): string | undefined {
  if (!effort) return undefined
  if (engine === 'codex') return effort === 'max' ? 'xhigh' : effort
  return CLAUDE_EFFORTS.has(effort) ? effort : undefined
}
/** Claude Code's `--effort` scale (live-switch.ts EFFORT_LEVELS). */
const CLAUDE_EFFORTS: ReadonlySet<string> = new Set(['low', 'medium', 'high', 'xhigh', 'max'])

/** What an engine switch keeps from the chat's launch: the client-supplied
 *  context of the chat. Not the engine's own choices (model, effort), the
 *  resume/segment placement the switch plans itself, the terminal size, nor a
 *  new chat's one-shot history cursor. */
export function engineSwitchLaunchContext(launch: SessionConfig | undefined): SessionConfig {
  if (!launch) return {}
  const keep: SessionConfig = {}
  if (launch.hookSyncFailed) keep.hookSyncFailed = true
  if (launch.codexHookProtocol) keep.codexHookProtocol = launch.codexHookProtocol
  if (launch.basePrompt !== undefined) keep.basePrompt = launch.basePrompt
  if (launch.thinkingDisplay !== undefined) keep.thinkingDisplay = launch.thinkingDisplay
  if (launch.transcriptMirrorDir !== undefined) keep.transcriptMirrorDir = launch.transcriptMirrorDir
  if (launch.extraArgs !== undefined) keep.extraArgs = launch.extraArgs
  if (launch.isSubAgent !== undefined) keep.isSubAgent = launch.isSubAgent
  if (launch.parentSessionId !== undefined) keep.parentSessionId = launch.parentSessionId
  return keep
}

/**
 * Continue the chat's conversation on the other engine, in the same chat
 * (conversation/manifest.ts). The joining engine starts first, beside the
 * leaving one; only once it runs does the conversation move to it (marker,
 * manifest, client reset) and the leaving engine stop. A start that fails
 * changes nothing: the leaving engine keeps the chat. An empty chat simply
 * restarts on the other engine.
 */
export async function switchSessionEngine(
  sessionId: string,
  target: { engine: AgentEngineId; model: string | null },
  ws: WS,
  userName: string,
  tokenId: string,
): Promise<EngineSwitchResult> {
  const old = sessions.get(sessionId)
  if (!old) throw new Error('Session not found')
  const t0 = performance.now()
  const fromEngine = old.engine ?? 'claude'
  const known = old.conversation ? loadManifest(old.conversation.dir) : null
  debugLog('Switching engine', { sessionId, from: fromEngine, to: target.engine, model: target.model })

  // Everything the leaving engine wrote so far is in the log before the
  // history for the joining one is read.
  old.segmentPump?.flush()
  const folderSuffix = old.cwd ? '-' + sanitizeDirName(old.cwd) : ''
  const sessionsDir = path.join(SESSIONS_BASE, tokenId + folderSuffix)
  const plan = await planSwitch({
    manifest: known,
    sessionsDir,
    from: {
      engine: fromEngine,
      nativeId: known ? activeSegment(known).nativeId : old.cliConversationId,
      settingsDir: old.settingsDir,
      model: old.model ?? null,
    },
    target,
  })
  // The first engine switch assigns a new logical chat id. Its Claude mode
  // must survive returning to another native segment, including a cold resume.
  if (plan && !known && fromEngine === 'claude' && old.launchConfig?.claudePermissionMode)
    retainClaudeMode(old, old.launchConfig.claudePermissionMode, plan.ref.id)
  const t1 = performance.now()

  const effort = switchedEffort(old.effort, target.engine)
  const session = await createSession(ws, userName, tokenId, {
    // The chat's launch context (the user's standing instructions, thinking
    // display, transcript mirror, sub-agent placement) belongs to the chat, not
    // to the engine: the joining engine starts with it, like a wake or restart.
    ...engineSwitchLaunchContext(old.launchConfig),
    carryRegistrations: old,
    cwd: old.cwd,
    cols: 120,
    rows: 40,
    engine: target.engine,
    ...(target.model ? { model: target.model } : {}),
    // The chat keeps the effort the user sees: the joining engine runs on it.
    ...(effort ? { effort } : {}),
    ...(plan
      ? { conversation: plan.ref, segmentStart: { settingsDir: plan.segment.settingsDir }, deferTranscript: true }
      : {}),
    bearerHash: old.bearerHash,
    protocolVersion: old.streamProtocol ?? 0,
    host: old.host,
  })
  const t2 = performance.now()

  // Commit: the conversation moves to the new segment; should that fail, the
  // new session goes and the leaving engine keeps the chat.
  old.segmentPump?.flush()
  let committed: ReturnType<typeof commitSwitch> | null
  try {
    committed = plan ? commitSwitch(plan) : null
  } catch (err) {
    destroySession(session.id, 'engine_switch')
    throw err
  }
  // The leaving engine stops talking to the client; the client replays the
  // unified log. Its queue goes with it: what it never got moves on, what it
  // got unconfirmed goes back to the user (session-ws reports both).
  const carried = sessionCliControl(old)?.retire() ?? { moved: [], returned: [] }
  old.isRestarting = true
  old.outputDebounce?.dispose()
  old.jsonlWatcher?.stop()
  old.statusLineWatcher?.stop()
  if (old.streamingProxy) {
    void old.streamingProxy.stop().catch(() => {})
    old.streamingProxy = undefined
  }
  rejectPendingForSession(sessionId, 'Engine switch')
  closeToolNotificationStream(sessionId)
  sessions.delete(sessionId)
  lifecycleLog('session_destroy', { sessionId, reason: 'engine_switch', ageMs: Date.now() - old.createdAt.getTime() })
  if (plan && committed) {
    // Clients and dashboards that still hold the chat's first id land here.
    if (!plan.existing && plan.from.nativeId) recordCompactLink(plan.from.nativeId, committed.id)
    sendToClient(ws, { type: 'jsonl:status', status: 'watching', compacted: true })
  }
  session.attachTranscript?.()
  void retireSwitchedSession(old).catch((err) =>
    warnLog('Switched-away engine did not stop cleanly', { sessionId, error: String(err) }),
  )

  const timings = { prepareMs: Math.round(t1 - t0), startMs: Math.round(t2 - t1) }
  const contextBytes = plan?.segment.contextBytes ?? 0
  infoLog('Engine switched', {
    from: fromEngine,
    to: target.engine,
    conversation: plan?.ref.id ?? null,
    contextBytes,
    ...timings,
  })
  return { session, timings, contextBytes, carried }
}
/**
 * Get a session by ID (for MCP routing).
 */
export function getSession(sessionId: string): PtySession | undefined {
  return sessions.get(sessionId)
}

/**
 * Get all active sessions.
 */
export function getAllSessions(): PtySession[] {
  return [...sessions.values()]
}

/**
 * Count active sessions for a specific user (by tokenId).
 */
export function countUserSessions(tokenId: string): number {
  let count = 0
  for (const s of sessions.values()) {
    if (s.tokenId === tokenId && s.state === 'running') count++
  }
  return count
}

/**
 * Graceful shutdown: kill all PTY sessions.
 */
export function shutdownAll(): void {
  debugLog('Shutting down all PTY sessions', { count: sessions.size })
  for (const [id, session] of sessions) {
    lifecycleLog('session_destroy', { sessionId: id, reason: 'shutdown' })
    session.outputDebounce?.dispose()
    try {
      session.pty.kill()
    } catch {}
    try {
      session.ws.close()
    } catch {}
    clearSessionInputState(session)
    closeToolNotificationStream(id)
    cleanupSessionDir(session.settingsDir)
  }
  sessions.clear()

  rejectAllPending('Server shutting down')
}

// ---------------------------------------------------------------------------
// I/O wrappers — preserve the (sessionId: string) public API by delegating
// to session-io's PtySession-taking helpers.
// ---------------------------------------------------------------------------

/**
 * Write PTY stdin data.
 */
export function writeInput(sessionId: string, data: string): boolean {
  const session = sessions.get(sessionId)
  if (!session) return false
  return writeInputToSession(session, data)
}

/**
 * Submit a full user message (bracketed paste + quiet-window gated CR).
 */
export function submitText(sessionId: string, text: string, submissionId?: string): void {
  const session = sessions.get(sessionId)
  if (!session) return
  submitTextToSession(session, text, submissionId)
}

/**
 * Resize PTY terminal.
 */
export function resizeTerminal(sessionId: string, cols: number, rows: number): void {
  const session = sessions.get(sessionId)
  if (!session) return
  resizeSessionTerminal(session, cols, rows)
}

// ---------------------------------------------------------------------------
// MCP call management (Server → Electron → Server)
// ---------------------------------------------------------------------------

/**
 * Send an MCP tool call to the client host via WebSocket. Resolves when it
 * responds (or rejects on timeout/denial).
 */
export function sendMcpCall(
  sessionId: string,
  toolName: string,
  input: Record<string, unknown>,
  signal?: AbortSignal,
  requestId?: string,
): Promise<unknown> {
  const session = sessions.get(sessionId)
  if (!session) return Promise.reject(new Error(`Session ${sessionId} not found`))
  return sendMcpCallToSession(session, toolName, input, signal, requestId)
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function cleanupSession(sessionId: string): void {
  const session = sessions.get(sessionId)
  if (!session) return

  session.outputDebounce?.dispose()
  session.jsonlWatcher?.stop()
  session.segmentPump?.stop()
  session.statusLineWatcher?.stop()
  // Reject this session's in-flight MCP calls so their promises + any
  // long-lived SSE stream/heartbeat (interactive tools never time out) don't
  // leak after the session is gone.
  rejectPendingForSession(sessionId, 'Session destroyed')
  // Normal exit/finalize: no MCP stream or undelivered tools/list_changed flag
  // may outlive the session (destroySession covers only explicit teardown).
  closeToolNotificationStream(sessionId)
  // Tear down the per-session MITM proxy (idempotent).
  if (session.streamingProxy) {
    void session.streamingProxy.stop().catch(() => {
      /* swallow */
    })
    session.streamingProxy = undefined
  }
  sessions.delete(sessionId)
  clearInputThrottle(sessionId)
  clearSessionInputState(session)
  // Don't delete settingsDir — keep it so --continue can find conversation history.
  // The dir is in /tmp and gets cleaned on reboot anyway.
  broadcastSessionCount()
}

function cleanupSessionDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch (err) {
    warnLog('Failed to cleanup session dir', { dir, error: String(err) })
  }
}

function broadcastSessionCount(): void {
  eventBus.emit('terminal:sessions', { count: sessions.size })
}

// ---------------------------------------------------------------------------
// Elicitation handling (resolving pending elicitation from Electron)
// ---------------------------------------------------------------------------

/**
 * Resolve a pending elicitation for a session.
 * Called when Electron sends elicitation:response.
 */
export function handleElicitationResponse(
  sessionId: string,
  requestId: string,
  action: 'accept' | 'deny' | 'dismiss',
  content?: Record<string, unknown>,
): void {
  const session = sessions.get(sessionId)
  if (!session) return

  const pending = session.pendingElicitations.get(requestId)
  if (!pending) {
    warnLog('Elicitation response for unknown requestId', { sessionId, requestId })
    return
  }

  session.pendingElicitations.delete(requestId)

  if (pending.deferred) {
    // HTTP already answered; inject the user's real reply as a normal follow-up
    // through the same serialized clear/paste/Enter path as every other submit.
    if (session.pty) {
      let text: string
      if (action === 'accept' && content) {
        const parts = Object.values(content).filter((v) => typeof v === 'string' && v.trim().length > 0) as string[]
        text = parts.length > 0 ? parts.join(' ') : JSON.stringify(content)
      } else if (action === 'dismiss' || action === 'deny') {
        text = `[User dismissed the question]`
      } else {
        text = '(User accepted without details)'
      }
      // The PTY may have exited between the guard and here (session died while
      // the user was answering) — a write to a dead pty can throw synchronously.
      try {
        submitTextToSession(session, text)
      } catch (err) {
        warnLog('Elicitation PTY write failed (session likely exited)', {
          sessionId,
          requestId,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }
    eventBus.emit('elicitation:resolved', { sessionId, requestId, action })
    debugLog('Elicitation deferred→PTY delivery', { sessionId, requestId, action })
    return
  }

  pending.resolve({ action, content })
  eventBus.emit('elicitation:resolved', { sessionId, requestId, action })
  debugLog('Elicitation resolved', { sessionId, requestId, action })
}

// ---------------------------------------------------------------------------
// Agent tree management
// ---------------------------------------------------------------------------

/**
 * Register a child session under a parent (agent/teammate spawn).
 */
export function registerChildSession(parentSessionId: string, childSessionId: string): void {
  const parent = sessions.get(parentSessionId)
  if (parent) {
    parent.childSessions.push(childSessionId)
    eventBus.emit('session:tree-updated', { parentSessionId, childSessionId })
  }
}

/** Delete only data resolved inside the authenticated caller's token namespace. */
export async function deleteSessionByConversationId(
  conversationId: string,
  user: string,
  tokenId: string,
): Promise<void> {
  function refuse(): never {
    warnLog('Session data deletion refused: conversation not owned by caller', { conversationId, user })
    throw new Error('Conversation not found in caller token namespace')
  }
  // Token IDs come from randomUUID(). A fixed-length ID makes the project
  // separator unambiguous; accepting a shortened ID could match another token.
  if (
    !tokenId ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(tokenId) ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(conversationId)
  )
    refuse()
  const basePath = path.resolve(SESSIONS_BASE)
  const isPlainDirectory = (dir: string): boolean => {
    try {
      const stat = fs.lstatSync(dir)
      return stat.isDirectory() && !stat.isSymbolicLink()
    } catch {
      return false
    }
  }
  if (!isPlainDirectory(basePath)) refuse()
  const tokenPaths = fs.readdirSync(basePath, { withFileTypes: true }).flatMap((entry) => {
    if (!entry.isDirectory()) return []
    if (entry.name !== tokenId) {
      if (!entry.name.startsWith(`${tokenId}-`)) return []
      const suffix = entry.name.slice(tokenId.length + 1)
      // Match only outputs of sanitizeDirName, including an underscore cut at
      // the 80-character limit. The sentinel prevents trimming that underscore.
      const canonical = sanitizeDirName(suffix.length === 80 ? `${suffix}x` : suffix)
      if (suffix.length > 80 || canonical !== suffix) return []
    }
    const tokenPath = path.join(basePath, entry.name)
    return isPlainDirectory(tokenPath) ? [tokenPath] : []
  })
  const meta = readArchiveMeta(conversationId)
  const projectsDir = path.join(os.homedir(), '.claude', 'projects')
  let target: { settingsDir: string; jsonlPath: string } | undefined
  // Root names may be inspected, but only caller-owned directories are entered.
  for (const tokenPath of tokenPaths) {
    for (const entry of fs.readdirSync(tokenPath, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const settingsDir = path.join(tokenPath, entry.name)
      if (!isPlainDirectory(settingsDir)) continue
      const slug = path.resolve(settingsDir).replace(/[^a-zA-Z0-9]/g, '-')
      const projectDir = path.join(projectsDir, slug)
      const jsonlPath = path.join(projectDir, `${conversationId}.jsonl`)
      // The server-written archive slug preserves legitimate deletion after CLI
      // expiry. An absent namespace or conflicting archive ownership fails closed.
      if (meta && meta.slug !== slug) continue
      if (meta?.slug === slug || (isPlainDirectory(projectDir) && fs.existsSync(jsonlPath))) {
        target = { settingsDir, jsonlPath }
        break
      }
    }
    if (target) break
  }
  if (!target) refuse()
  for (const session of sessions.values()) {
    if (
      session.tokenId === tokenId &&
      (session.cliConversationId === conversationId || session.conversationAliases?.includes(conversationId))
    ) {
      throw new Error('Cannot delete an active session — close it first')
    }
  }
  for (const session of sessions.values()) {
    if (session.tokenId === tokenId && session.conversation?.id === conversationId) {
      throw new Error('Cannot delete an active session — close it first')
    }
  }
  debugLog('Deleting session data', { conversationId, settingsDir: target.settingsDir, user })
  // A multi-engine conversation: every segment's directory, native transcript
  // and archive go too (only directories under this token's session root).
  const tokenRoots = tokenPaths.map((p) => path.resolve(p) + path.sep)
  deleteConversationFiles(target.settingsDir, (dir) => {
    const resolved = path.resolve(dir)
    return tokenRoots.some((root) => resolved.startsWith(root)) && isPlainDirectory(resolved)
  })
  dropArchivedTranscript(conversationId)
  forgetModelSelection(conversationId)
  forgetEffortSelection(conversationId)
  try {
    forgetClaudeMode(tokenId, conversationId)
  } catch {
    warnLog('Could not remove the saved Claude permission mode for the deleted conversation')
  }
  fs.rmSync(target.settingsDir, { recursive: true, force: true })
  // Do not follow a project-directory link even when an archive identified ownership.
  if (isPlainDirectory(path.dirname(target.jsonlPath))) {
    fs.rmSync(target.jsonlPath, { force: true })
    forgetDigest(target.jsonlPath)
  }
}

/**
 * Build the session tree for a token ID (for sidebar display).
 */
export function getSessionTree(tokenId: string): import('./types').TreeNode[] {
  const userSessions = [...sessions.values()].filter((s) => s.tokenId === tokenId)
  const roots = userSessions.filter((s) => !s.parentSessionId)

  function buildNode(session: PtySession): import('./types').TreeNode {
    const children = session.childSessions
      .map((id) => sessions.get(id))
      .filter((s): s is PtySession => !!s)
      .map(buildNode)

    const folder = xbasename(session.cwd)
    return {
      id: session.id,
      type: session.isSubAgent ? 'agent' : 'session',
      label: session.isSubAgent ? `Agent (${folder})` : `#${session.inputCount} ${folder || 'session'}`,
      status: session.state === 'running' ? 'active' : session.state === 'exited' ? 'exited' : 'idle',
      cwd: session.cwd,
      children,
      parentId: session.parentSessionId || undefined,
      folderName: folder || undefined,
      sessionTitle: session.sessionTitle || undefined,
    }
  }

  return roots.map(buildNode)
}
