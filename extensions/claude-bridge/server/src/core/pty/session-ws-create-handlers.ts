import { sendFrameNow } from './session-wire'
import { tokenHash } from '@kamin/bridge-host/sync-namespace'
import { resolveToken } from '../auth/tokens'
import { codexRuntime } from '../codex/codex-runtime'
import { newChatRefusal } from '../engine/engine-auth'
import { EngineDisabledError } from '../engine/engine-enablement'
import { requestedEngine } from '../engine/engines'
import { debugLog, errorLog } from '../logging'
import { lifecycleLog } from '../logging/lifecycle'
import { EngineConfigurationError } from './engine-driver'
import { isSafeModelId } from './live-switch'
import { SessionAdmissionError } from './session-admission'
import { EngineUnavailableError, retryOpening, sendConfigurationError } from './session-error'
import { createSession } from './session-manager'
import { sendAgentPreferences } from './session-ws-agent'
import type { SocketContext, SocketMessage } from './session-ws-context'
import { publishAttachedState } from './session-ws-ready'
import { attachLiveSession, claimPreviousSession } from './session-ws-live'
import { bindStartedSession, clientLaunchConfig, startedSession } from './session-ws-start'
import { startupStep } from './session-startup'
import { errorText } from '@kamin/bridge-contracts/error-text'
export async function handleSessionCreate(ctx: SocketContext, msg: SocketMessage<'session:create'>): Promise<void> {
  // INC-2026-0070: a create carries no conversation id by definition —
  // the journal shows whether a tab asked for a fresh session.
  lifecycleLog('session_request', { requestKind: 'create', resumeRequested: false })
  const operation = ctx.beginStartup('replace_start')
  try {
    // Authenticate token
    const resolved = await startupStep(operation.signal, 'Authenticating session', () => resolveToken(msg.token))
    if (!ctx.ownsStartup(operation)) return
    if (!resolved) {
      ctx.sendError(ctx.ws, 'Invalid token', 4001, 'Invalid token')
      return
    }

    ctx.retireBinding('replace_start')

    // Admission reservations in createSession cover pending startups too.
    try {
      const requested = requestedEngine(msg.engine)
      const model = isSafeModelId(msg.model) ? msg.model : undefined
      const previous = claimPreviousSession({
        previousSessionId: msg.previousSessionId,
        tokenId: resolved.tokenId,
        ws: ctx.ws,
        holder: ctx.sessionWsMap.get(String(msg.previousSessionId)),
        want: { engine: requested ?? 'claude', cwd: msg.cwd || '', model },
      })
      if (previous) {
        ctx.authenticatedSessionId = previous.id
        ctx.authenticatedUser = resolved.userName
        ctx.authenticatedTokenId = resolved.tokenId
        attachLiveSession({ ...ctx.liveAttach, live: previous, msg, tokenId: resolved.tokenId })
        return
      }
      if (requested) {
        const refusal = await startupStep(operation.signal, 'Checking engine', () =>
          newChatRefusal(requested, { runtime: codexRuntime() }),
        )
        if (!ctx.ownsStartup(operation)) return
        if (refusal) {
          ctx.sendError(ctx.ws, refusal.reason, undefined, undefined, false, refusal.kind)
          return
        }
      }
      const bearerHash = tokenHash(msg.token)
      const session = await startupStep(
        operation.signal,
        'Starting session',
        () =>
          createSession(
            ctx.ws,
            resolved.userName,
            resolved.tokenId,
            {
              ...clientLaunchConfig(msg, bearerHash),
              ...(requested ? { engine: requested } : {}),
              ...(model ? { model } : {}),
            },
            operation.signal,
          ),
        (late) => ctx.releaseLateSession(late, operation),
      )

      if (!ctx.ownsStartup(operation)) {
        ctx.releaseLateSession(session, operation)
        return
      }

      bindStartedSession(ctx, session, resolved)

      sendFrameNow(ctx.ws, {
        type: 'session:created',
        ...startedSession(session),
      })
      publishAttachedState(session, true)
      void sendAgentPreferences(ctx.ws, resolved.tokenId)

      debugLog('Session WS authenticated', {
        sessionId: session.id,
        userName: resolved.userName,
      })
    } catch (err) {
      if (!ctx.ownsStartup(operation)) return
      if (err instanceof EngineConfigurationError) {
        sendConfigurationError(ctx.ws, err.message)
        return
      }
      // A disabled engine refuses every next create the same way.
      if (err instanceof EngineDisabledError) {
        ctx.sendError(ctx.ws, err.message, undefined, undefined, false, 'disabled')
        return
      }
      const errMsg = errorText(err)
      errorLog('Failed to create session', { error: errMsg })
      ctx.sendError(
        ctx.ws,
        `Failed to create session: ${errMsg}`,
        err instanceof SessionAdmissionError && err.kind === 'token' ? 4002 : undefined,
        'Max sessions reached',
        true,
        err instanceof EngineUnavailableError ? 'unavailable' : undefined,
      )
    }
    return
  } catch (error) {
    if (ctx.ownsStartup(operation)) ctx.sendError(ctx.ws, retryOpening('Session authentication failed', error))
  } finally {
    operation.dispose()
    if (ctx.startup === operation) ctx.startup = undefined
  }
  return
}
