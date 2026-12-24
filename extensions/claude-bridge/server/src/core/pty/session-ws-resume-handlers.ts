import { acquireResumeLock } from './session-resume-lock'
import { sendFrameNow } from './session-wire'
import { workspacePermission } from '@kamin/bridge-contracts/permission-policy'
import { loadCompactLinksFor } from './compact-links'
import { tokenHash } from '@kamin/bridge-host/sync-namespace'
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
import { mcpTasks } from './mcp-tasks'
import { findSessionByConversation, followCompactLinks } from './session-manager'
import { UnreadableManifestError } from '../conversation/manifest'
import { ConversationAlreadyOwnedError } from './session-conversation-owner'
import { ResumeNotFoundError } from './session-resume-not-found'
import { sendAgentPreferences } from './session-ws-agent'
import type { SocketContext, SocketMessage } from './session-ws-context'
import { reuseResumedSession } from './session-ws-resume-reuse'
import { SESSION_PROTOCOLS } from './session-ws-policy'
import { openAsleep } from './session-ws-asleep-opening'
import { createOpeningSession } from './session-ws-resume-opening'
import { startupStep } from './session-startup'
export async function handleSessionResume(ctx: SocketContext, msg: SocketMessage<'session:resume'>): Promise<void> {
  lifecycleLog('session_request', {
    requestKind: 'resume',
    resumeRequested: Boolean(msg.conversationId),
    resumeConversationId: msg.conversationId,
  })
  const operation = ctx.beginStartup('replace_resume')
  let releaseResumeLock: () => void = () => {}
  let resumeEnd: ResumeEnd = 'superseded'
  try {
    const resolved = await startupStep(operation.signal, 'Authenticating session', () => resolveToken(msg.token))
    const stored = resolved && msg.conversationId
    if (stored) await startupStep(operation.signal, 'Loading conversation links', () => loadCompactLinksFor(stored))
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
        infoLog('Resume: canonicalized to chain tip before lock', { requested: msg.conversationId, tip: canonical })
        msg.conversationId = canonical
      }
    }
    const resumeLockKey = msg.conversationId ? `${resolved.tokenId}:${msg.conversationId}` : null
    if (resumeLockKey) {
      if (ctx.resumeLocks.has(resumeLockKey)) lifecycleLog('resume_wait')
      releaseResumeLock = await acquireResumeLock(ctx.resumeLocks, resumeLockKey, operation.signal)
    }

    // Reattach path: the conversation's CLI is still alive (client WS
    // dropped and reconnected within the detach grace window, or the
    // same conversation is being opened from a fresh app instance).
    // Binding the new WS to the live session instead of killing +
    // respawning is what protects the JSONL from double-writer forks.
    if (!ctx.ownsStartup(operation)) return
    const live = findSessionByConversation(resolved.tokenId, msg.conversationId)
    if (live) {
      resumeEnd = 'reused'
      reuseResumedSession(ctx, msg, resolved, live)
      releaseResumeLock()
      return
    }
    // A background tab's own reconnect starts nothing: it sleeps until the user acts in it.
    const unfinished = !!msg.taskOwner && mcpTasks.hasWorkingOwner(msg.taskOwner)
    if (msg.attachOnly && !unfinished) {
      resumeEnd = 'not_running'
      sendFrameNow(ctx.ws, { type: 'session:not-running' })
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
        // The CLI is respawned, so it gets the prompt too, as a new session does.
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
      if (msg.startAsleep && !unfinished) {
        await openAsleep(ctx, msg, sessionConfig, requestedId, resolved, operation)
        resumeEnd = 'asleep'
        return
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

      sendFrameNow(ctx.ws, {
        // The opening already said session:created.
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
      })
      // Messages that waited for the start go once the CLI takes input.
      if (openGate) {
        try {
          await ctx.untilInputReady(session, ctx.WAKE_INPUT_READY_MS, operation.signal)
        } catch (error) {
          ctx.startLost = `The chat could not start: ${error instanceof Error ? error.message : String(error)}. Retry opening the chat.`
          ctx.returnHeldForStart(ctx.startLost)
          ctx.retireBinding('startup_unclaimed')
          throw error
        } finally {
          openGate()
        }
      }

      ctx.publishAttachedState(session, true)
      void sendAgentPreferences(ctx.ws, resolved.tokenId)
      // Fresh sessions have no JSONL until the first message. Complete
      // the empty replay now so the client can accept that message.
      if (session.resumeNotFound || session.resumedOnFreshThread) {
        sendFrameNow(ctx.ws, {
          type: 'jsonl:status',
          ...conversationIdentityStamp(session),
          status: 'watching',
          replayComplete: true,
        })
      }

      // Send initial tree to this client
      ctx.broadcastTree(resolved.tokenId)

      // Fire BridgeReconnect bridge-emit event — the client just
      // re-attached to (or first-attached to) this resumed session.
      void import('../hooks/bridge-emitter')
        .then(({ emitBridgeEvent }) =>
          emitBridgeEvent('BridgeReconnect', {
            sessionId: session.id,
            conversationId: msg.conversationId,
          }),
        )
        .catch((error) => debugLog('Reconnect hook failed', { error: String(error) }))

      debugLog('Session resumed via WS', { sessionId: session.id, conversationId: msg.conversationId })
    } catch (err) {
      if (!ctx.ownsStartup(operation)) return
      if (err instanceof ConversationAlreadyOwnedError) {
        resumeEnd = 'reused'
        reuseResumedSession(ctx, msg, resolved, err.session)
        return
      }
      if (err instanceof EngineConfigurationError) {
        resumeEnd = 'configuration_error'
        sendConfigurationError(ctx.ws, err.message)
        return
      }
      const errMsg = err instanceof Error ? err.message : String(err)
      if (err instanceof ResumeNotFoundError) {
        resumeEnd = 'not_found'
        sendFrameNow(ctx.ws, { type: 'session:resume-not-found' })
        return
      }
      // Opening again would end the same way: the client shows why and waits.
      if (err instanceof EngineDisabledError || err instanceof UnreadableManifestError) {
        resumeEnd = err instanceof EngineDisabledError ? 'engine_disabled' : 'failed'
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
      ctx.sendError(
        ctx.ws,
        `Session startup failed: ${error instanceof Error ? error.message : String(error)}. Retry opening the chat.`,
      )
    }
  } finally {
    releaseResumeLock()
    operation.dispose()
    if (ctx.startup === operation) ctx.startup = undefined
    lifecycleLog('session_request_end', { requestKind: 'resume', requestEnd: resumeEnd })
  }
}
