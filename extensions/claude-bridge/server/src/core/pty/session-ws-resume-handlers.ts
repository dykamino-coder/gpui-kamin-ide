import { storageFailure } from '../utils/file-state'
import { acquireResumeLock, resumeLockKey as lockKey } from './session-resume-lock'
import { sendFrameNow } from './session-wire'
import { loadCompactLinksFor } from './compact-links'
import { tokenHash } from '@kamin/bridge-host/sync-namespace'
import { resolveToken } from '../auth/tokens'
import { EngineDisabledError } from '../engine/engine-enablement'
import { requestedEngine } from '../engine/engines'
import { debugLog, errorLog, infoLog } from '../logging'
import { lifecycleLog, type ResumeEnd } from '../logging/lifecycle'
import type { SessionConfig } from '../types/pty'
import { EngineConfigurationError } from './engine-driver'
import { SessionAdmissionError } from './session-admission'
import { conversationIdentityStamp } from './session-conversation-identity'
import { EngineUnavailableError, retryOpening, sendConfigurationError } from './session-error'
import { mcpTasks } from './mcp-tasks'
import { findSessionByConversation, followCompactLinks } from './session-manager'
import { UnreadableManifestError } from '../conversation/manifest'
import { ConversationAlreadyOwnedError, waitForHandover } from './session-conversation-owner'
import { ResumeNotFoundError } from './session-resume-not-found'
import { sendAgentPreferences } from './session-ws-agent'
import type { SocketContext, SocketMessage } from './session-ws-context'
import { publishAttachedState, untilChatTakesInput } from './session-ws-ready'
import { reuseResumedSession } from './session-ws-resume-reuse'
import { bindStartedSession, clientLaunchConfig, startedSession } from './session-ws-start'
import { openAsleep } from './session-ws-asleep-opening'
import { createOpeningSession } from './session-ws-resume-opening'
import { startupStep } from './session-startup'
import { publishOpeningWindow } from './sleep-window'
import { errorText } from '@kamin/bridge-contracts/error-text'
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
    const resumeLockKey = msg.conversationId ? lockKey(resolved.tokenId, msg.conversationId) : null
    if (resumeLockKey) {
      if (ctx.resumeLocks.has(resumeLockKey)) lifecycleLog('resume_wait')
      releaseResumeLock = await acquireResumeLock(ctx.resumeLocks, resumeLockKey, operation.signal)
      // A native id can have a different lock than the chat's shared id.
      await waitForHandover(resolved.tokenId, [msg.conversationId], operation.signal)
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
      const launchConfig = (): SessionConfig => ({
        // The CLI is respawned, so it gets the prompt too, as a new session does.
        ...clientLaunchConfig(msg, bearerHash),
        resumeConversationId: msg.conversationId,
        noSpawnOnNotFound: msg.noSpawnOnNotFound === true,
        ...(resumeEngine ? { engine: resumeEngine } : {}),
      })
      if (msg.startAsleep && !unfinished) {
        await openAsleep(ctx, msg, launchConfig(), requestedId, resolved, operation)
        resumeEnd = 'asleep'
        return
      }
      const opened = await createOpeningSession(ctx, msg, launchConfig(), requestedId, resolved, operation)
      if (!opened) {
        resumeEnd = 'engine_disabled'
        return
      }
      const { session, openGate, opening } = opened

      if (!ctx.ownsStartup(operation)) {
        openGate?.()
        ctx.releaseLateSession(session, operation)
        return
      }

      resumeEnd = 'started'
      bindStartedSession(ctx, session, resolved)

      sendFrameNow(ctx.ws, {
        // The opening already said session:created.
        type: opening ? 'session:started' : 'session:created',
        ...startedSession(session),
        resumeNotFound: session.resumeNotFound || undefined,
      })
      if (!opening)
        publishOpeningWindow(ctx.ws, {
          tokenId: resolved.tokenId,
          sessionId: session.id,
          names: [session.conversation?.id, session.cliConversationId, msg.conversationId, requestedId],
          asleep: false,
        })
      // Messages that waited for the start go once the CLI takes input.
      if (openGate) {
        try {
          await untilChatTakesInput(session, operation.signal)
        } catch (error) {
          if (operation.destroyReason === 'engine_switch') {
            // Another engine's pick stopped this start. No message has reached its session.
            ctx.releaseLateSession(session, operation)
            ctx.sessionWsMap.delete(session.id)
            ctx.authenticatedSessionId = null
            throw error
          }
          ctx.startLost = retryOpening('The chat could not start', error)
          ctx.returnHeldForStart(ctx.startLost)
          ctx.retireBinding('startup_unclaimed')
          throw error
        } finally {
          openGate()
        }
      }

      publishAttachedState(session, true)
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
      const errMsg = errorText(err)
      if (err instanceof ResumeNotFoundError) {
        resumeEnd = 'not_found'
        sendFrameNow(ctx.ws, { type: 'session:resume-not-found' })
        return
      }
      // Opening again would end the same way: the client shows why and waits.
      if (err instanceof EngineDisabledError || err instanceof UnreadableManifestError) {
        resumeEnd = err instanceof EngineDisabledError ? 'engine_disabled' : 'failed'
        ctx.sendError(
          ctx.ws,
          err.message,
          undefined,
          undefined,
          false,
          err instanceof EngineDisabledError ? 'disabled' : undefined,
        )
        return
      }
      resumeEnd = 'failed'
      errorLog('Failed to resume session', { error: errMsg })
      ctx.sendError(
        ctx.ws,
        storageFailure(err) ?? `Failed to resume session: ${errMsg}`,
        err instanceof SessionAdmissionError && err.kind === 'token' ? 4002 : undefined,
        'Max sessions reached',
        true,
        err instanceof EngineUnavailableError ? 'unavailable' : undefined,
      )
    } finally {
      releaseResumeLock()
    }
    return
  } catch (error) {
    if (ctx.ownsStartup(operation)) {
      resumeEnd = 'auth_failed'
      ctx.sendError(ctx.ws, storageFailure(error) ?? retryOpening('Session startup failed', error))
    }
  } finally {
    releaseResumeLock()
    operation.dispose()
    if (ctx.startup === operation) ctx.startup = undefined
    lifecycleLog('session_request_end', { requestKind: 'resume', requestEnd: resumeEnd })
  }
}
