import type { SocketContext } from './session-ws-context'
import { dispatchSocketMessage } from './session-ws-dispatch'
import { sleepAction, URGENT_WAKE } from './session-ws-policy'
export { sleepAction } from './session-ws-policy'
// ============================================================================
// Session WebSocket — multiplexed PTY stream + MCP on /ws/session
// ============================================================================

import type { Server as HttpServer } from 'http'
import { randomUUID } from 'node:crypto'
import { WebSocketServer, WebSocket as WS } from 'ws'
import { engineOrLegacy } from '../engine/engines'
import { eventBus } from '../events/bus'
import { sessionClosing } from '../hooks/session-end'
import { captureSleepingSessionEnd, type SleepingSessionEnd } from '../hooks/sleeping-session-end'
import { debugLog, errorLog, warnLog } from '../logging'
import { lifecycleLog, type DestroyReason } from '../logging/lifecycle'
import { registerWsRoute } from '../server/ws'
import type { PtySession, SessionConfig } from '../types/pty'
import type { ClientToServerMsg } from '../types/ws'
import { changeClaudeModeInPlace } from './claude-mode-switch'
import {
  bypassBeforePlan,
  flushedPristineTranscript,
  isClaudeMode,
  observedClaudeMode,
  permissionChangeBlocker,
  pristineClaudeChatId,
  publishClaudePermissions,
  retainClaudeMode,
} from './claude-permissions'
import { runningShellCount } from './commands'
import { engineDriver } from './engine-drivers'
import { mcpTasks } from './mcp-tasks'
import { OpeningAgentPreview } from './opening-agent-preview'
import { engineModeChangeBlocker, retainEngineMode, selectedEngineMode } from './permission-modes'
import { settlePlanApproval } from './plan-approval'
import { sessionCliControl } from './session-cli-control'
import { codexBinding } from './session-codex'
import { isDisposableUnattached } from './session-disposable'
import { sendActionError, sendSessionError } from './session-error'
import { acquireWakeSlot, promoteWake, registerHibernationHandle, type WakeTicket } from './session-hibernation'
import { inputBudget } from './session-input-budget'
import { isTerminalResponseInput, notifyAfterPreparation } from './session-input-coordinator'
import { resendSessionTitle, sendToClient } from './session-io'
import {
  createSession,
  destroySession,
  detachGraceMs,
  detachSession,
  findSessionByConversation,
  getSession,
  getSessionTree,
  hibernateSession,
} from './session-manager'
import { hasInflightMcpCall } from './session-mcp-call'
import { broadcastAgentPreferences } from './session-ws-agent'
import { ConfigMailbox } from './session-ws-opening'
import { wsDeflateOptions } from './ws-compression'

/** A client's per-chat thinking display, validated: unknown values keep the default. */
function thinkingDisplayChoice(value: unknown): Pick<SessionConfig, 'thinkingDisplay'> {
  return value === 'summarized' || value === 'updates' ? { thinkingDisplay: value } : {}
}

/** A queued message the leaving CLI had taken but not confirmed when the chat
 *  moved to the other engine: it is not sent on, the user decides. */
export const SWITCH_RETURNED_WARNING =
  'The chat moved to the other engine before this queued message was confirmed, so it was not sent on. ' +
  'Check the chat; your text is back in the input.'

/**
 * Map: sessionId → WS client.
 * Used by MCP HTTP handler to find the correct KaminIDE client.
 */
/** Transcript download chunk size, in bytes. Small enough that each frame
 *  serialises quickly and progress moves visibly; large enough that a 36MB
 *  transcript is ~36 frames rather than thousands. */
const DOWNLOAD_CHUNK_BYTES = 1024 * 1024
/** Порог обратного давления выгрузки — вчетверо ниже общего предела 16 МиБ:
 *  выгрузка не должна подводить соединение к границе, за которой обычные кадры
 *  сессии начнут БРОСАТЬСЯ. */
const DOWNLOAD_DRAIN = { limit: 4 * 1024 * 1024, pollMs: 25, timeoutMs: 60_000 }

/** Source bytes one segment response may carry. The reply is a single frame by
 *  protocol and must stay well under the 16 MiB per-connection send cap. */
const SEGMENT_RESPONSE_MAX_BYTES = 8 * 1024 * 1024

const sessionWsMap = new Map<string, WS>()

/**
 * Map: tokenId → Set of WS clients (for broadcasting tree updates).
 */
const tokenWsMap = new Map<string, Set<WS>>()
// In-flight session:resume по `${tokenId}:${conversationId}` — сериализация
// конкурентных резюмов одного диалога (см. комментарий в case 'session:resume').
const resumeLocks = new Map<string, Promise<void>>()
// Страховка от повисшего лока, если владелец упал вне внутреннего try.
const RESUME_LOCK_SAFETY_MS = 30_000

// Model selectors follow sign-in and sign-out of either engine live.
let agentAuthBroadcast: Promise<void> = Promise.resolve()
const pushAgentAuth = (): void => {
  agentAuthBroadcast = agentAuthBroadcast
    .then(() => broadcastAgentPreferences(tokenWsMap))
    .catch((error) => debugLog('agent auth broadcast failed', { error: (error as Error).message }))
}
eventBus.on('claude:account-updated', pushAgentAuth)
eventBus.on('codex:account-updated', pushAgentAuth)

/**
 * Get the WS client for a session (used by mcp-http-handler).
 */
/** What a message does to a chat whose CLI hibernates: `wake` respawns it
 *  first, `pass` needs no CLI, `ignore` has nothing to act on (its effect, if
 *  any, is kept for the wake), `release` drops the sleeping chat from this
 *  socket (a new chat, or an explicit end). */
/** What a sleeping chat keeps: enough to respawn it as it was. The stopped
 *  session object (output buffer, watchers, MCP log) is left to the GC. */
type SleepingChat = Pick<
  PtySession,
  | 'id'
  | 'tokenId'
  | 'cliConversationId'
  | 'settingsDir'
  | 'engine'
  | 'effort'
  | 'model'
  | 'streamProtocol'
  | 'host'
  | 'bearerHash'
  | 'conversation'
  | 'launchConfig'
  | 'registeredTools'
  | 'registeredResources'
  | 'registeredResourceTemplates'
  | 'registeredPrompts'
>

function sleepingChat(s: PtySession): SleepingChat {
  return {
    id: s.id,
    tokenId: s.tokenId,
    cliConversationId: s.cliConversationId,
    settingsDir: s.settingsDir,
    engine: s.engine,
    effort: s.effort,
    model: s.model,
    streamProtocol: s.streamProtocol,
    host: s.host,
    bearerHash: s.bearerHash,
    conversation: s.conversation,
    launchConfig: s.launchConfig,
    registeredTools: s.registeredTools,
    registeredResources: s.registeredResources,
    registeredResourceTemplates: s.registeredResourceTemplates,
    registeredPrompts: s.registeredPrompts,
  }
}
// Twenty CLIs booting at once on a small server can take well over ten seconds;
// waiting is better than falling back to terminal typing with a warning.
const WAKE_INPUT_READY_MS = 30_000

/** Resolves once the CLI accepts input (or after `limitMs`: delivery then
 *  takes the ordinary fallback path rather than waiting forever). */
async function untilInputReady(session: PtySession, limitMs: number): Promise<void> {
  const deadline = Date.now() + limitMs
  while (Date.now() < deadline && session.state === 'running') {
    const control = sessionCliControl(session)
    if (!control || control.inputReady()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

const IDLE_COMMANDS_REQUEST_MS = 10_000

// Preparation can read attachments through the source's workspace executor.
// Its outcomes must settle before the switch can commit; only new commands wait.
/** Messages that begin or end a session binding themselves. */
const STARTS = new Set(['session:create', 'session:resume', 'session:end'])
/** An engine switch the chat's end (or another start) overtook. */
const SWITCH_SUPERSEDED = 'The agent switch was stopped: the chat ended or restarted meanwhile'

const SWITCH_COMPLETIONS = new Set([
  'session:end',
  'mcp:executor-ready',
  'mcp:receipt',
  'mcp:permission-check',
  'mcp:todo-check',
  'mcp:progress',
  'mcp:response',
  'mcp:denied',
  'hook:response',
  'elicitation:response',
])

export function getSessionWs(sessionId: string): WS | undefined {
  return sessionWsMap.get(sessionId)
}
// The CLI may have reported activity before the client learned this session id.
function publishAttachedState(session: PtySession, title = false): void {
  publishClaudePermissions(session)
  if (title) resendSessionTitle(session)
  codexBinding(session)?.pushPlanLimits()
  const control = sessionCliControl(session)
  if (control?.authoritative()) control.snapshot()
}

/** Attach the client host at /ws/session. */
export function attachSessionWebSocket(_server: HttpServer): void {
  // perMessageDeflate: bulk frames (history pages, replays, top-ups, large
  // tool results) are repetitive JSON that deflates 5-10×, and the `ws` CLIENT
  // offers the extension by default; the server just has to accept it (ws-server
  // default is OFF). Small frames are sent as they are: deflating every live
  // record (~1-2 KiB) was the largest single cost on the main thread with 200
  // chats streaming, for a few hundred bytes saved each. Uncompressed and
  // compressed messages mix freely on one permessage-deflate connection (RFC
  // 7692 §6: RSV1 is set per message). The cut-off is `wsCompressMinBytes()`.
  // `ws` honours `threshold` only without server context takeover; with it
  // (the old setting) every frame was deflated whatever its size. Each bulk frame
  // is self-similar enough to keep its ratio on its own, and the connection no
  // longer carries a sliding window between messages.
  const wss = new WebSocketServer({
    noServer: true,
    perMessageDeflate: wsDeflateOptions(),
  })
  registerWsRoute('/ws/session', wss)

  wss.on('connection', (ws: WS) => {
    let authenticatedSessionId: string | null = null
    let authenticatedUser: string | null = null
    let authenticatedTokenId: string | null = null
    let socketGone = false
    // An engine switch replaces the chat's session; messages sent meanwhile
    // (a prompt typed right after the pick) wait for the new one instead of
    // failing with 'Not authenticated' and dropping the socket.
    let engineSwitch: Promise<unknown> | null = null
    const openingAgent = new OpeningAgentPreview()
    let cliPending: string | null = null
    let startLost: string | null = null
    /** Messages that wait for that start, by submission id: a failed start
     *  gives each its text back before the socket is closed. */
    const heldForStart = new Map<string, string>()
    const returnHeldForStart = (warning: string) => {
      for (const [id, text] of heldForStart)
        sendToClient(ws, {
          type: 'session:submission',
          id,
          text,
          state: 'cancelled',
          rejected: true,
          cancelable: false,
          warning,
          createdAt: Date.now(),
        })
    }
    const configMailbox = new ConfigMailbox()
    const liveAttach = { ws, mailbox: configMailbox, sockets: sessionWsMap, tokenSockets: tokenWsMap, broadcastTree }
    // Why the chat has no session after a restart that could start neither the
    // new nor the previous settings: messages that waited for it are refused
    // with this text, not with a fatal 'Not authenticated'.
    let restartLost: string | null = null
    type Startup = { reason?: 'disconnected' | 'ended' | 'replaced'; destroyReason?: DestroyReason }
    let startup: Startup | undefined
    const beginStartup = (reason: DestroyReason): Startup => {
      if (startup) {
        startup.reason ??= 'replaced'
        startup.destroyReason ??= reason
      }
      return (startup = {})
    }
    const ownsStartup = (operation: Startup) =>
      startup === operation && !operation.reason && !socketGone && ws.readyState === WS.OPEN
    const cancelStartup = (reason: Startup['reason']) => {
      openingAgent.stop()
      configMailbox.reset()
      if (startup) {
        startup.reason ??= reason
        if (reason === 'ended') startup.destroyReason ??= 'explicit_end'
      }
      startup = undefined
    }
    const dropTokenIndex = () => {
      if (!authenticatedTokenId) return
      const clients = tokenWsMap.get(authenticatedTokenId)
      clients?.delete(ws)
      if (clients?.size === 0) tokenWsMap.delete(authenticatedTokenId)
      authenticatedTokenId = null
    }
    const retireBinding = (reason: DestroyReason) => {
      dropTokenIndex()
      if (authenticatedSessionId && sessionWsMap.get(authenticatedSessionId) === ws) {
        sessionWsMap.delete(authenticatedSessionId)
        destroySession(authenticatedSessionId, reason)
      }
      authenticatedSessionId = null
      authenticatedUser = null
    }
    const releaseLateSession = (session: PtySession, operation: Startup) => {
      // A newer socket may already have stolen this registered session.
      if (session.ws !== ws || (sessionWsMap.has(session.id) && sessionWsMap.get(session.id) !== ws)) return
      if (operation.reason === 'ended' || operation.reason === 'replaced')
        destroySession(session.id, operation.destroyReason)
      // A session that finished starting after its socket left was never
      // delivered to any client. One that carries no conversation (a new
      // chat nobody wrote into) cannot be resumed by any client: the grace
      // window only kept a live engine nobody would attach, counted against
      // the token's session limit. A resumed or continued one keeps it.
      else if (isDisposableUnattached(session)) destroySession(session.id, 'startup_unclaimed')
      else detachSession(session.id)
    }
    const sendError: typeof sendSessionError = (socket, error, code, reason, retry) => {
      const session =
        authenticatedSessionId && sessionWsMap.get(authenticatedSessionId) === socket
          ? getSession(authenticatedSessionId)
          : undefined
      if (!session) return sendSessionError(socket, error, code, reason, retry)
      const done = sessionClosing(session).done
      retireBinding('explicit_end')
      void done.then(() => sendSessionError(socket, error, code, reason, retry))
    }

    // Heartbeat: detect half-open sockets that the OS hasn't reported as
    // closed. Common when the client suspends (laptop lid close), drops a
    // VPN, or roams between WiFi networks — TCP RST never arrives, so the
    // server keeps thinking the WS is alive and never destroys the session.
    // We send a ping every 15s; if we don't get a pong by the next tick,
    // forcibly terminate the connection so 'close' fires and cleanup runs.
    let isAlive = true
    ws.on('pong', () => {
      isAlive = true
    })
    const heartbeat = setInterval(() => {
      if (!isAlive) {
        debugLog('Session WS heartbeat timeout — terminating', { sessionId: authenticatedSessionId })
        try {
          ws.terminate()
        } catch {
          /* ignore */
        }
        return
      }
      isAlive = false
      try {
        ws.ping()
      } catch {
        /* socket already closing */
      }
    }, 15_000)

    // The client's command report drives redelivery of lost calls and the
    // running-commands view. It is only time-critical while something runs:
    // a call in flight, an MCP task, or a background shell. An idle chat is
    // asked every 10 s instead of every second (200 chats × 2 frames/s was a
    // steady share of the main thread).
    let lastCommandsRequest = 0
    const commandsTimer = setInterval(() => {
      if (!authenticatedSessionId || sessionWsMap.get(authenticatedSessionId) !== ws) return
      const session = getSession(authenticatedSessionId)
      const now = Date.now()
      const live =
        !!session &&
        (hasInflightMcpCall(session.id) ||
          runningShellCount(session) > 0 ||
          (!!session.mcpEndpoint && mcpTasks.hasWorkingOwner(session.mcpEndpoint.id)))
      if (!live && now - lastCommandsRequest < IDLE_COMMANDS_REQUEST_MS) return
      lastCommandsRequest = now
      sendToClient(ws, { type: 'commands:request' })
    }, 1000)
    commandsTimer.unref?.()
    ws.once('close', () => clearInterval(commandsTimer))

    // ── Idle hibernation (session-hibernation.ts) ──────────────────────────
    // While asleep the chat has no CLI: `asleep` keeps the stopped session's
    // object (launch config, model, effort, registrations) and `done` settles
    // once its teardown finished. The next message that needs the CLI wakes it.
    let asleep: {
      session: SleepingChat
      done: Promise<void>
      cols: number
      rows: number
      pendingEnd: SleepingSessionEnd
    } | null = null
    const hibernate = () => {
      const id = authenticatedSessionId
      const session = id ? getSession(id) : undefined
      if (!id || !session || asleep || startup || engineSwitch || socketGone || sessionWsMap.get(id) !== ws)
        return false
      lifecycleLog('session_hibernate', {
        sessionId: id,
        idleMs: Date.now() - session.lastActivityAt.getTime(),
        conversationId: session.cliConversationId ?? undefined,
      })
      sessionWsMap.delete(id)
      const { cols, rows } = session.pty
      const pendingEnd = captureSleepingSessionEnd(session, () => ws)
      asleep = { session: sleepingChat(session), done: hibernateSession(id), cols, rows, pendingEnd }
      sendHibernationState(id, 'asleep')
      return true
    }
    const unregisterHibernation = registerHibernationHandle({
      awakeSessionId: () =>
        !asleep &&
        !startup &&
        !engineSwitch &&
        authenticatedSessionId &&
        sessionWsMap.get(authenticatedSessionId) === ws
          ? authenticatedSessionId
          : null,
      hibernate,
    })

    // Hibernation as the client sees it, on the ordinary activity frame: an
    // asleep chat is idle at its prompt (typing into it sends `session:warm`),
    // a waking one shows a working status until its new CLI reports itself.
    const sendHibernationState = (sessionId: string, hibernation: 'asleep' | 'waking' | 'awake') =>
      sendToClient(ws, {
        type: 'session:activity',
        sessionId,
        hookDriven: true,
        rawTitle: hibernation === 'waking' ? 'Waking up the session…' : '',
        isWorking: hibernation === 'waking',
        waiting: false,
        ...(hibernation === 'asleep' ? { promptReady: true } : {}),
        hibernation,
      })
    ws.once('close', unregisterHibernation)

    // The wake in flight, if any: its pool ticket is promoted when a message
    // arrives for a chat that was only warming up.
    let waking: { ticket: WakeTicket; run: Promise<boolean> } | null = null
    const wake = (urgent: boolean): Promise<boolean> => {
      const sleeping = asleep!
      const old = sleeping.session
      const operation = beginStartup('replace_resume')
      const started = Date.now()
      const ticket: WakeTicket = { urgent }
      // The client shows the chat as waking until the new CLI reports itself.
      sendHibernationState(old.id, 'waking')
      const run = (async (): Promise<boolean> => {
        const release = await acquireWakeSlot(undefined, ticket)
        const slotAt = Date.now()
        let spawnedAt: number | undefined
        try {
          await sleeping.done
          if (!ownsStartup(operation)) return false
          // Another socket may have resumed this chat meanwhile (reconnect on
          // a new connection): never run two CLIs on one transcript.
          const launch = old.launchConfig ?? {}
          const identity = old.cliConversationId ?? launch.pristineClaudeId
          if (identity && findSessionByConversation(old.tokenId, identity))
            throw new Error('chat already running elsewhere')
          // A conversation the engine never wrote (an empty chat whose id agy
          // names at start) cannot be continued: it starts afresh, as a restart does.
          const nativeId =
            old.cliConversationId &&
            (old.conversation ||
              engineDriver(engineOrLegacy(old.engine)).hasNativeConversation?.(
                old.settingsDir,
                old.cliConversationId,
              ) !== false)
              ? old.cliConversationId
              : undefined
          const resumeId =
            nativeId ??
            (launch.pristineClaudeId && flushedPristineTranscript(old.settingsDir, launch.pristineClaudeId)
              ? launch.pristineClaudeId
              : undefined)
          const fresh = await createSession(ws, authenticatedUser!, old.tokenId, {
            ...launch,
            cols: sleeping.cols,
            rows: sleeping.rows,
            effort: old.effort || undefined,
            model: old.model || undefined,
            protocolVersion: old.streamProtocol ?? 0,
            host: old.host,
            bearerHash: old.bearerHash,
            carryRegistrations: old,
            history: undefined,
            noSpawnOnNotFound: launch.claudePermissionMode && resumeId ? true : undefined,
            segmentStart: undefined,
            deferTranscript: undefined,
            // An empty chat had nothing to resume: it starts fresh, same cwd/model.
            resumeConversationId: resumeId,
            reuseSettingsDir: old.cliConversationId || launch.pristineClaudeId ? old.settingsDir : undefined,
            conversation: old.conversation,
          })
          if (!ownsStartup(operation)) {
            releaseLateSession(fresh, operation)
            return false
          }
          fresh.streamProtocol = old.streamProtocol ?? 0
          spawnedAt = Date.now()
          // The slot is held until the CLI takes input: a CLI boot is CPU-bound
          // well past the spawn, and twenty at once would all finish late.
          // Messages that woke the chat wait until the CLI takes input the normal
          // way; delivered earlier they would fall back to terminal typing.
          await untilInputReady(fresh, WAKE_INPUT_READY_MS)
          if (!ownsStartup(operation)) {
            releaseLateSession(fresh, operation)
            return false
          }
          sleeping.pendingEnd.cancel()
          asleep = null
          authenticatedSessionId = fresh.id
          sessionWsMap.set(fresh.id, ws)
          authenticatedTokenId = old.tokenId
          if (!tokenWsMap.has(old.tokenId)) tokenWsMap.set(old.tokenId, new Set())
          tokenWsMap.get(old.tokenId)!.add(ws)
          ws.send(
            JSON.stringify({
              type: 'session:restarted',
              sessionId: fresh.id,
              mcpTaskOwner: fresh.mcpEndpoint?.id,
              codexCollaboration: codexBinding(fresh)?.agent.collaboration,
              effort: fresh.effort,
              model: fresh.model,
            }),
          )
          sendHibernationState(fresh.id, 'awake')
          publishAttachedState(fresh)
          const now = Date.now()
          // Phases: pool wait, server-side start (teardown wait, settings,
          // MCP endpoint, spawn), CLI boot until its input channel is up.
          lifecycleLog('session_wake', {
            sessionId: fresh.id,
            waitedMs: now - started,
            urgent: ticket.urgent,
            slotMs: slotAt - started,
            startMs: spawnedAt! - slotAt,
            bootMs: now - spawnedAt!,
          })
          return true
        } catch (err) {
          if (!ownsStartup(operation)) return false
          const error = err instanceof Error ? err.message : String(err)
          errorLog('Session wake failed', { sessionId: old.id, error })
          asleep = null
          authenticatedSessionId = null
          // The client's ordinary path for a dead CLI: it resumes the chat.
          sendToClient(ws, { type: 'session:exit', code: -1, sessionId: old.id })
          return false
        } finally {
          release()
          if (startup === operation) startup = undefined
        }
      })()
      engineSwitch = run
      waking = { ticket, run }
      void run.finally(() => {
        if (engineSwitch === run) engineSwitch = null
        if (waking?.run === run) waking = null
      })
      return run
    }

    ws.on('message', async (raw: Buffer | string) => {
      if (socketGone || ws.readyState !== WS.OPEN) return
      let msg: ClientToServerMsg
      try {
        msg = JSON.parse(typeof raw === 'string' ? raw : raw.toString())
      } catch {
        sendError(ws, 'Invalid JSON')
        return
      }
      // Never waits behind the start: the start waits for it.
      if (msg.type === 'session:config-ready') {
        configMailbox.deliver(
          {
            hookSyncFailed: msg.attachId === undefined ? msg.hookSyncFailed === true : msg.hookSyncFailed !== false,
            codexHookProtocol: msg.codexHookProtocol === 1 ? 1 : undefined,
          },
          msg.attachId,
        )
        return
      }
      if (msg.type === 'session:ping') return void ws.send('{"type":"session:pong"}') // liveness: at once, wakes nothing
      // In arrival order: an answer for an earlier resume is void; one while this resume awaits its token is kept.
      if (msg.type === 'session:resume' || msg.type === 'session:create') configMailbox.reset()
      const waited = holdWhileWaiting(msg)
      if (waited === false) return
      try {
        await handleMessage(msg)
      } finally {
        waited?.()
      }
    })

    // Input waiting for a wake or switch reserves its budget first or goes
    // back to the client with the reason (false).
    const holdWhileWaiting = (msg: ClientToServerMsg): (() => void) | false | undefined => {
      if (msg.type !== 'session:submitText' && msg.type !== 'session:input') return undefined
      if (!asleep && !engineSwitch) return undefined
      if (msg.type === 'session:input' && isTerminalResponseInput(msg.data)) return undefined
      const owner = asleep?.session ?? (authenticatedSessionId ? getSession(authenticatedSessionId) : undefined)
      if (!owner) return undefined
      const budget = inputBudget(owner)
      const text = typeof msg.data === 'string' ? msg.data : ''
      if (msg.type === 'session:input') {
        const reserved = budget.reserve(Buffer.byteLength(text))
        if (typeof reserved !== 'string') return reserved.release
        sendActionError(ws, reserved)
        return false
      }
      const key = `waiting:${msg.submissionId ?? randomUUID()}`
      const refused = budget.hold(key, text)
      if (!refused) return () => budget.settle(key)
      if (msg.submissionId)
        sendToClient(ws, {
          type: 'session:submission',
          sessionId: owner.id,
          id: msg.submissionId,
          text,
          state: 'cancelled',
          rejected: true,
          cancelable: false,
          warning: refused,
          createdAt: Date.now(),
        })
      else sendActionError(ws, refused)
      return false
    }

    const socketContext: SocketContext = {
      get authenticatedSessionId() {
        return authenticatedSessionId
      },
      set authenticatedSessionId(value) {
        authenticatedSessionId = value
      },
      get authenticatedUser() {
        return authenticatedUser
      },
      set authenticatedUser(value) {
        authenticatedUser = value
      },
      get authenticatedTokenId() {
        return authenticatedTokenId
      },
      set authenticatedTokenId(value) {
        authenticatedTokenId = value
      },
      get socketGone() {
        return socketGone
      },
      set socketGone(value) {
        socketGone = value
      },
      get engineSwitch() {
        return engineSwitch
      },
      set engineSwitch(value) {
        engineSwitch = value
      },
      get cliPending() {
        return cliPending
      },
      set cliPending(value) {
        cliPending = value
      },
      get startLost() {
        return startLost
      },
      set startLost(value) {
        startLost = value
      },
      get restartLost() {
        return restartLost
      },
      set restartLost(value) {
        restartLost = value
      },
      get startup() {
        return startup
      },
      set startup(value) {
        startup = value
      },
      ws,
      beginStartup,
      cancelStartup,
      ownsStartup,
      releaseLateSession,
      retireBinding,
      sendError,
      openingAgent,
      configMailbox,
      heldForStart,
      returnHeldForStart,
      liveAttach,
      broadcastTree,
      sessionWsMap,
      tokenWsMap,
      resumeLocks,
      publishAttachedState,
      thinkingDisplayChoice,
      untilInputReady,
      DOWNLOAD_CHUNK_BYTES,
      DOWNLOAD_DRAIN,
      SEGMENT_RESPONSE_MAX_BYTES,
      RESUME_LOCK_SAFETY_MS,
      WAKE_INPUT_READY_MS,
      SWITCH_RETURNED_WARNING,
      SWITCH_SUPERSEDED,
    }
    const handleMessage = async (msg: ClientToServerMsg): Promise<void> => {
      if (msg.type === 'session:change-claude-permission-mode') {
        const id = authenticatedSessionId
        if (!id || msg.sessionId !== id) return
        const session = getSession(id)
        if (!session || session.ws !== ws || sessionWsMap.get(id) !== ws || asleep || startup || engineSwitch) {
          sendToClient(ws, {
            type: 'session:claude-permissions',
            sessionId: id,
            available: [],
            reason: 'The selected chat is not available for a mode change.',
          })
          return
        }
        // The driver declares how its engine changes modes; an engine without
        // a declared change, or launch modes it never received, is answered
        // explicitly instead of falling into another engine's rules.
        const change = engineDriver(engineOrLegacy(session.engine)).permissionModeChange
        if (change === 'launch' ? !session.permissionModes : change !== 'native') {
          sendToClient(ws, {
            type: 'session:claude-permissions',
            sessionId: id,
            available: [],
            reason: 'This engine has no permission modes to change from the chat.',
          })
          return
        }
        // A mode picked while a plan waits for approval approves it, leaving
        // Plan for that mode (plan-approval.ts): the engine is busy with the
        // plan and could not change its mode otherwise.
        if (
          typeof msg.mode === 'string' &&
          msg.mode !== 'plan' &&
          settlePlanApproval(session, { action: 'accept', content: { mode: msg.mode } })
        ) {
          publishClaudePermissions(session)
          return
        }
        // Launch modes: a launch setting, applied by restarting the engine on
        // its conversation (permission-modes.ts).
        if (change === 'launch' && session.permissionModes) {
          const mode = typeof msg.mode === 'string' ? msg.mode : ''
          const reason = engineModeChangeBlocker(session, mode)
          if (reason) {
            publishClaudePermissions(session, reason)
            // The startup command can own an apparently idle prompt. Report the
            // current mode once it releases input. Only the client knows whether
            // the user still wants to change it.
            if (session.permissionModes.includes(mode)) {
              notifyAfterPreparation(session, () => {
                if (session.ws !== ws || sessionWsMap.get(id) !== ws || getSession(id) !== session) return
                if (!asleep && !startup && !engineSwitch && !engineModeChangeBlocker(session, mode))
                  publishClaudePermissions(session)
              })
            }
            return
          }
          if (selectedEngineMode(session) === mode) {
            publishClaudePermissions(session)
            return
          }
          try {
            retainEngineMode(session, mode)
          } catch {
            publishClaudePermissions(session, 'The mode could not be saved.')
            return
          }
          session.launchConfig = { ...session.launchConfig, permissionMode: mode }
          publishClaudePermissions(session)
          if (!hibernate()) {
            publishClaudePermissions(session, 'The chat changed before it could restart.')
            return
          }
          await wake(true)
          return
        }
        if (!isClaudeMode(msg.mode))
          return publishClaudePermissions(session, 'Select the requested mode in the native Console.')
        // In the running CLI when its own mode cycle reaches the pick
        // (claude-mode-switch.ts); otherwise a restart on its conversation.
        if (await changeClaudeModeInPlace(session, msg.mode)) return
        const pristineId = pristineClaudeChatId(session)
        const reason = permissionChangeBlocker(session, pristineId)
        if (reason) return publishClaudePermissions(session, reason)
        try {
          retainClaudeMode(session, msg.mode)
          session.launchConfig = {
            ...session.launchConfig,
            claudePermissionMode: msg.mode,
            claudeBypassBeforePlan: bypassBeforePlan(session, msg.mode),
            pristineClaudeId: pristineId,
          }
          publishClaudePermissions(session)
          if (observedClaudeMode(session) === msg.mode) return
          // No await between admission and stopping the idle terminal. The normal
          // wake path owns the old process, socket, transcript and queued input.
          if (!hibernate()) {
            publishClaudePermissions(session, 'The chat changed before it could restart.')
            return
          }
          await wake(true)
        } catch {
          publishClaudePermissions(session, 'The mode could not be saved. Reconnect using the native Console.')
        }
        return
      }
      if (asleep) {
        // Before waiting on a wake: a message is confirmed at once (it waits in
        // order for the new CLI), and a warm-up it lands on goes to the front.
        // Focus and cursor reports from the client's terminal answer the stopped
        // CLI; they are not input and must not wake the chat.
        if (msg.type === 'session:input' && isTerminalResponseInput(msg.data)) return
        const action = sleepAction(msg.type)
        if (action === 'wake' && msg.type === 'session:submitText' && msg.submissionId)
          sendToClient(ws, {
            type: 'session:submission',
            sessionId: asleep.session.id,
            id: msg.submissionId,
            text: msg.data,
            state: 'queued',
            cancelable: false,
            createdAt: Date.now(),
          })
        if (action === 'wake' && waking && URGENT_WAKE.has(msg.type)) promoteWake(waking.ticket)
        if (action === 'warm') {
          if (!engineSwitch) void wake(false)
          return
        }
      }
      if (cliPending && msg.type === 'jsonl:subagent-select') void openingAgent.select(msg.agentId)
      if (cliPending && msg.type === 'session:submitText' && msg.submissionId) {
        heldForStart.set(msg.submissionId, msg.data)
        sendToClient(ws, {
          type: 'session:submission',
          sessionId: cliPending,
          id: msg.submissionId,
          text: msg.data,
          state: 'queued',
          cancelable: false,
          createdAt: Date.now(),
        })
      }
      // An earlier waiter can start another switch as the previous gate opens.
      while (engineSwitch && !SWITCH_COMPLETIONS.has(msg.type)) {
        await engineSwitch.catch(() => {})
        if (socketGone || ws.readyState !== WS.OPEN) return
        if (restartLost && !authenticatedSessionId && !STARTS.has(msg.type)) {
          sendActionError(ws, restartLost)
          return
        }
        if (startLost && !authenticatedSessionId && !STARTS.has(msg.type)) {
          // A held message already got its text back (returnHeldForStart).
          if (msg.type !== 'session:submitText' || !msg.submissionId) sendActionError(ws, startLost)
          return
        }
      }
      if (asleep) {
        const sleeping = asleep
        switch (sleepAction(msg.type)) {
          case 'warm':
            return
          case 'ignore':
            if (msg.type === 'session:resize' && msg.cols > 0 && msg.rows > 0) {
              sleeping.cols = msg.cols
              sleeping.rows = msg.rows
            } else if (msg.type === 'mcp:register-external-tools' && Array.isArray((msg as any).tools)) {
              sleeping.session.registeredTools = (msg as any).tools
            } else if (msg.type === 'mcp:register-external-content') {
              sleeping.session.registeredResources = Array.isArray(msg.resources) ? msg.resources : []
              sleeping.session.registeredResourceTemplates = Array.isArray(msg.resourceTemplates)
                ? msg.resourceTemplates
                : []
              sleeping.session.registeredPrompts = Array.isArray(msg.prompts) ? msg.prompts : []
            } else if (msg.type === 'session:update-base-prompt' && typeof msg.basePrompt === 'string') {
              sleeping.session.launchConfig = {
                ...(sleeping.session.launchConfig ?? {}),
                basePrompt: msg.basePrompt,
              }
            }
            return
          case 'pass':
            break
          case 'release': {
            // A new chat or an explicit end on this socket: the sleeping chat
            // now actually ends, so its deferred SessionEnd hooks run once.
            await sleeping.done
            if (asleep === sleeping) {
              asleep = null
              authenticatedSessionId = null
            }
            const releaseReason =
              msg.type === 'session:end'
                ? 'explicit_end'
                : msg.type === 'session:create'
                  ? 'replace_start'
                  : 'replace_resume'
            await sleeping.pendingEnd.run(releaseReason)
            if (socketGone || ws.readyState !== WS.OPEN) return
            break
          }
          case 'wake':
            if (!(await (engineSwitch ?? wake(URGENT_WAKE.has(msg.type))))) return
            if (socketGone || ws.readyState !== WS.OPEN) return
            break
        }
      }
      await dispatchSocketMessage(socketContext, msg)
    }

    // Shared teardown for close/error. A bare WS drop DETACHES the session
    // (grace window awaiting reattach) instead of killing the CLI — the old
    // instant destroySession here was the root cause of JSONL corruption
    // (mid-write kill + instant-reconnect double writer).
    const handleSocketGone = () => {
      clearInterval(heartbeat)
      socketGone = true
      cancelStartup('disconnected')
      dropTokenIndex()
      if (asleep) {
        const sleeping = asleep
        asleep = null
        authenticatedSessionId = null
        const identity = sleeping.session.cliConversationId ?? sleeping.session.launchConfig?.pristineClaudeId
        sleeping.pendingEnd.scheduleOnDisconnect(detachGraceMs(), sleeping.done, () =>
          Boolean(identity && findSessionByConversation(sleeping.session.tokenId, identity)),
        )
        return
      }
      if (!authenticatedSessionId) return

      // Stale-ws guard: if another WS already took over this session
      // (reattach steal), this socket's teardown must not touch it.
      if (sessionWsMap.get(authenticatedSessionId) !== ws) {
        authenticatedSessionId = null
        return
      }

      debugLog('Session WS disconnected — detaching', {
        sessionId: authenticatedSessionId,
        userName: authenticatedUser,
      })
      sessionWsMap.delete(authenticatedSessionId)

      // Clean up token WS map
      const session = getSession(authenticatedSessionId)
      if (session) {
        const clients = tokenWsMap.get(session.tokenId)
        if (clients) {
          clients.delete(ws)
          if (clients.size === 0) tokenWsMap.delete(session.tokenId)
        }
      }

      detachSession(authenticatedSessionId)
      authenticatedSessionId = null
    }

    ws.on('close', handleSocketGone)

    ws.on('error', (err) => {
      warnLog('Session WS error', { error: String(err) })
      handleSocketGone()
    })
  })
}

/**
 * Build and broadcast the session tree to all WS clients for a given token.
 */
function broadcastTree(tokenId: string): void {
  const clients = tokenWsMap.get(tokenId)
  if (!clients || clients.size === 0) return

  const tree = getSessionTree(tokenId)
  const msg = JSON.stringify({ type: 'session:tree-update', tree })

  for (const ws of clients) {
    if (ws.readyState === WS.OPEN) {
      ws.send(msg)
    }
  }
}

// Listen for tree changes and broadcast to affected clients.
eventBus.on('session:tree-updated', (data: any) => {
  // Find the tokenId from the parent session
  const parentSession = getSession(data?.parentSessionId)
  if (parentSession) {
    broadcastTree(parentSession.tokenId)
  }
})

// Also broadcast on session:created and session:destroyed (tree shape changes)
eventBus.on('session:created', (data: any) => {
  if (data?.tokenId) broadcastTree(data.tokenId)
})

eventBus.on('session:destroyed', (event: any) => {
  const data = event?.data ?? event
  const socket = sessionWsMap.get(data?.sessionId)
  sessionWsMap.delete(data?.sessionId)
  if (socket && ![...sessionWsMap.values()].includes(socket)) {
    const clients = tokenWsMap.get(data?.tokenId)
    clients?.delete(socket)
    if (clients?.size === 0) tokenWsMap.delete(data.tokenId)
  }
  if (data?.tokenId) broadcastTree(data.tokenId)
})
