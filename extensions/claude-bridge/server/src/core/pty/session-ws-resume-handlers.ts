import { workspacePermission } from '../../shared/permission-policy'
import { tokenHash } from '../../shared/sync-namespace'
import { resolveToken } from '../auth/tokens'
import { EngineDisabledError } from '../engine/engine-enablement'
import { requestedEngine } from '../engine/engines'
import { debugLog, errorLog, infoLog } from '../logging'
import { lifecycleLog, type ResumeEnd } from '../logging/lifecycle'
import type { SessionConfig } from '../types/pty'
import { EngineConfigurationError } from './engine-driver'
import { normalizeHostDeclaration } from './host-declaration'
import { SessionAdmissionError } from './session-admission'
import { codexBinding } from './session-codex'
import { conversationIdentityStamp } from './session-conversation-identity'
import { sendConfigurationError } from './session-error'
import { INPUT_BUDGET } from './session-input-budget'
import { findSessionByConversation, followCompactLinks } from './session-manager'
import { ResumeNotFoundError } from './session-resume-not-found'
import { sendAgentPreferences } from './session-ws-agent'
import type { SocketContext, SocketMessage } from './session-ws-context'
import { attachLiveSession } from './session-ws-live'
import { SESSION_PROTOCOLS } from './session-ws-policy'
import { createOpeningSession } from './session-ws-resume-opening'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.session-ws-resume-handlers')
export async function handleSessionResume(ctx: SocketContext, msg: SocketMessage<'session:resume'>): Promise<void> {
  lifecycleLog('session_request', {
    requestKind: 'resume',
    resumeRequested: Boolean(msg.conversationId),
    resumeConversationId: msg.conversationId,
  })
  const operation = ctx.beginStartup('replace_resume')
  let releaseResumeLock: () => void = () => {}
  // How the request ended, written once below: an early return used to
  // leave the journal with the request and nothing after it.
  let resumeEnd: ResumeEnd = 'superseded'
  try {
    const resolved = await resolveToken(msg.token)
    if (!ctx.ownsStartup(operation)) return
    if (!resolved) {
      resumeEnd = 'invalid_token'
      ctx.sendError(ctx.ws, 'Invalid token', 4001, 'Invalid token')
      return
    }

    ctx.retireBinding('replace_resume')
    // Lock aliases together, but preserve the client's identity for preview.
    const requestedId = msg.conversationId
    if (msg.conversationId) {
      const canonical = followCompactLinks(msg.conversationId)
      if (canonical !== msg.conversationId) {
        infoLog('Resume: canonicalized to chain tip before lock', {
          requested: msg.conversationId,
          tip: canonical,
        })
        msg.conversationId = canonical
      }
    }
    const resumeLockKey = msg.conversationId ? `${resolved.tokenId}:${msg.conversationId}` : null
    if (resumeLockKey) {
      if (ctx.resumeLocks.has(resumeLockKey)) lifecycleLog('resume_wait')
      while (ctx.resumeLocks.has(resumeLockKey)) {
        await ctx.resumeLocks.get(resumeLockKey)!.catch(() => {
          /* wait for either outcome */
        })
      }
      if (!ctx.ownsStartup(operation)) return
      let resolveLock!: () => void
      const lock = new Promise<void>((resolve) => {
        resolveLock = resolve
      })
      ctx.resumeLocks.set(resumeLockKey, lock)
      const safety = setTimeout(() => {
        releaseResumeLock()
      }, ctx.RESUME_LOCK_SAFETY_MS)
      releaseResumeLock = () => {
        clearTimeout(safety)
        if (ctx.resumeLocks.get(resumeLockKey) === lock) ctx.resumeLocks.delete(resumeLockKey)
        resolveLock()
      }
    }

    // Reattach path: the conversation's CLI is still alive (client WS
    // dropped and reconnected within the detach grace window, or the
    // same conversation is being opened from a fresh app instance).
    // Binding the new WS to the live session instead of killing +
    // respawning is what protects the JSONL from double-writer forks.
    if (!ctx.ownsStartup(operation)) return
    const live = findSessionByConversation(resolved.tokenId, msg.conversationId)
    if (live) {
      lifecycleLog('resume_reuse', { sessionId: live.id, resumeConversationId: msg.conversationId })
      resumeEnd = 'reused'
      ctx.authenticatedSessionId = live.id
      ctx.authenticatedUser = resolved.userName
      ctx.authenticatedTokenId = resolved.tokenId
      attachLiveSession({ ...ctx.liveAttach, live, msg, tokenId: resolved.tokenId })
      debugLog('Session reattached via WS', {
        sessionId: live.id,
        conversationId: msg.conversationId,
      })
      releaseResumeLock()
      return
    }

    try {
      // The client's engine of a chat this server does not have; any
      // engine it does not run is refused, not resumed as Claude.
      const resumeEngine = requestedEngine(msg.engine)
      const bearerHash = tokenHash(msg.token)
      const sessionConfig: SessionConfig = {
        cwd: msg.cwd,
        workspacePermission: workspacePermission(msg.workspacePermission),
        cols: msg.cols,
        rows: msg.rows,
        resumeConversationId: msg.conversationId,
        effort: typeof msg.effort === 'string' && msg.effort.length <= 32 ? msg.effort : undefined,
        noSpawnOnNotFound: msg.noSpawnOnNotFound === true,
        ...(resumeEngine ? { engine: resumeEngine } : {}),
        // A resumed session respawns the CLI, so it must carry the
        // prompt too — otherwise the instructions only ever applied to
        // brand-new sessions.
        basePrompt: msg.basePrompt,
        ...ctx.thinkingDisplayChoice(msg.thinkingDisplay),
        transcriptMirrorDir: msg.transcriptMirrorDir,
        host: normalizeHostDeclaration(msg.host),
        bearerHash,
        hookSyncFailed: msg.hookSyncFailed === true,
        codexHookProtocol: msg.codexHookProtocol === 1 ? 1 : undefined,
        protocolVersion: msg.protocolVersion ?? 0,
        history: msg.history,
        carryRegistrations: Array.isArray(msg.externalTools) ? { registeredTools: msg.externalTools } : undefined,
      }
      const { session, openGate, opening } = await createOpeningSession(
        ctx,
        msg,
        sessionConfig,
        requestedId,
        resolved,
        operation,
      )

      if (!ctx.ownsStartup(operation)) {
        openGate?.()
        ctx.releaseLateSession(session, operation)
        return
      }

      resumeEnd = 'started'
      ctx.authenticatedSessionId = session.id
      ctx.authenticatedUser = resolved.userName
      ctx.authenticatedTokenId = resolved.tokenId
      ctx.sessionWsMap.set(session.id, ctx.ws)

      // Track WS by tokenId for tree broadcasts
      if (!ctx.tokenWsMap.has(resolved.tokenId)) ctx.tokenWsMap.set(resolved.tokenId, new Set())
      ctx.tokenWsMap.get(resolved.tokenId)!.add(ctx.ws)

      ctx.ws.send(
        JSON.stringify({
          // The opening already said session:created: now its CLI runs.
          type: opening ? 'session:started' : 'session:created',
          ...SESSION_PROTOCOLS,
          inputBytes: INPUT_BUDGET.bytes,
          sessionId: session.id,
          mcpTaskOwner: session.mcpEndpoint?.id,
          codexCollaboration: codexBinding(session)?.agent.collaboration,
          effort: session.effort,
          model: session.model,
          settingsDir: session.settingsDir,
          resumeNotFound: session.resumeNotFound || undefined,
          engine: session.engine ?? 'claude',
        }),
      )
      // Messages that waited for the start go once the CLI takes input.
      if (openGate) void ctx.untilInputReady(session, ctx.WAKE_INPUT_READY_MS).finally(openGate)

      ctx.publishAttachedState(session, true)
      void sendAgentPreferences(ctx.ws, resolved.tokenId)
      // Fresh sessions have no JSONL until the first message. Complete
      // the empty replay now so the client can accept that message.
      if (session.resumeNotFound || session.resumedOnFreshThread) {
        ctx.ws.send(
          JSON.stringify({
            type: 'jsonl:status',
            ...conversationIdentityStamp(session),
            status: 'watching',
            replayComplete: true,
          }),
        )
      }

      // Send initial tree to this client
      ctx.broadcastTree(resolved.tokenId)

      // Fire BridgeReconnect bridge-emit event — the client just
      // re-attached to (or first-attached to) this resumed session.
      try {
        const { emitBridgeEvent } = await import('../hooks/bridge-emitter')
        if (!ctx.ownsStartup(operation)) return
        await emitBridgeEvent('BridgeReconnect', {
          sessionId: session.id,
          conversationId: msg.conversationId,
        })
      } catch {
        /* ignore */
      }

      debugLog('Session resumed via WS', {
        sessionId: session.id,
        conversationId: msg.conversationId,
      })
    } catch (err) {
      if (!ctx.ownsStartup(operation)) return
      if (err instanceof EngineConfigurationError) {
        resumeEnd = 'configuration_error'
        sendConfigurationError(ctx.ws, err.message)
        return
      }
      const errMsg = err instanceof Error ? err.message : String(err)
      if (err instanceof ResumeNotFoundError) {
        resumeEnd = 'not_found'
        ctx.ws.send(JSON.stringify({ type: 'session:resume-not-found' }))
        return
      }
      if (err instanceof EngineDisabledError) {
        resumeEnd = 'engine_disabled'
        ctx.sendError(ctx.ws, err.message, undefined, undefined, false)
        return
      }
      resumeEnd = 'failed'
      errorLog('Failed to resume session', { error: errMsg })
      ctx.sendError(
        ctx.ws,
        `Failed to resume session: ${errMsg}`,
        err instanceof SessionAdmissionError && err.kind === 'token' ? 4002 : undefined,
        'Max sessions reached',
      )
    } finally {
      releaseResumeLock()
    }
    return
  } catch (error) {
    if (ctx.ownsStartup(operation)) {
      resumeEnd = 'auth_failed'
      ctx.sendError(ctx.ws, 'Session authentication failed')
    }
  } finally {
    releaseResumeLock()
    if (ctx.startup === operation) ctx.startup = undefined
    lifecycleLog('session_request_end', { requestKind: 'resume', requestEnd: resumeEnd })
  }
  return
}
