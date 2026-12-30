import { sendFrameNow } from './session-wire'
import { tokenHash } from '@kamin/bridge-host/sync-namespace'
import { resolveToken } from '../auth/tokens'
import { codexRuntime } from '../codex/codex-runtime'
import { chooseEngineForNewChat } from '../engine/engine-auth'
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
      // A new chat on a signed-out engine opens on the signed-in one,
      // with a notice. Older clients send no engine and keep Claude;
      // an engine this server does not run is refused.
      const requested = requestedEngine(msg.engine)
      const engineChoice = requested
        ? await startupStep(operation.signal, 'Selecting engine', () =>
            chooseEngineForNewChat(requested, { runtime: codexRuntime() }),
          )
        : null
      if (!ctx.ownsStartup(operation)) return
      const sameEngine = !requested || engineChoice?.engine === requested
      const model = sameEngine && isSafeModelId(msg.model) ? msg.model : undefined
      const previous = claimPreviousSession({
        previousSessionId: msg.previousSessionId,
        tokenId: resolved.tokenId,
        ws: ctx.ws,
        holder: ctx.sessionWsMap.get(String(msg.previousSessionId)),
        want: { engine: engineChoice?.engine ?? 'claude', cwd: msg.cwd || '', model },
      })
      if (previous) {
        ctx.authenticatedSessionId = previous.id
        ctx.authenticatedUser = resolved.userName
        ctx.authenticatedTokenId = resolved.tokenId
        const created = engineChoice?.notice ? { engineNotice: engineChoice.notice } : undefined
        attachLiveSession({ ...ctx.liveAttach, live: previous, msg, tokenId: resolved.tokenId, created })
        return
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
              // Explicit per chat: clients send the user's main agent (agent:preferences).
              ...(engineChoice ? { engine: engineChoice.engine } : {}),
              // Model and effort belong to the requested engine, even when both support the same level.
              ...(sameEngine ? {} : { effort: undefined }),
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
        ...(engineChoice?.notice ? { engineNotice: engineChoice.notice } : {}),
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
      const errMsg = err instanceof Error ? err.message : String(err)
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
