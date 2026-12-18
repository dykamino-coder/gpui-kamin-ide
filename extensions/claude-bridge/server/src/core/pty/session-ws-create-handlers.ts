import { workspacePermission } from '@kamin/bridge-contracts/permission-policy'
import { tokenHash } from '@kamin/bridge-host/sync-namespace'
import { resolveToken } from '../auth/tokens'
import { codexRuntime } from '../codex/codex-runtime'
import { chooseEngineForNewChat } from '../engine/engine-auth'
import { EngineDisabledError } from '../engine/engine-enablement'
import { requestedEngine } from '../engine/engines'
import { debugLog, errorLog } from '../logging'
import { lifecycleLog } from '../logging/lifecycle'
import { EngineConfigurationError } from './engine-driver'
import { normalizeHostDeclaration } from './host-declaration'
import { isSafeModelId } from './live-switch'
import { SessionAdmissionError } from './session-admission'
import { codexBinding } from './session-codex'
import { sendConfigurationError } from './session-error'
import { INPUT_BUDGET } from './session-input-budget'
import { createSession } from './session-manager'
import { sendAgentPreferences } from './session-ws-agent'
import type { SocketContext, SocketMessage } from './session-ws-context'
import { attachLiveSession, claimPreviousSession } from './session-ws-live'
import { SESSION_PROTOCOLS } from './session-ws-policy'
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
              // Explicit per chat: clients send the user's main agent (agent:preferences).
              ...(engineChoice ? { engine: engineChoice.engine } : {}),
              cwd: msg.cwd,
              workspacePermission: workspacePermission(msg.workspacePermission),
              cols: msg.cols,
              rows: msg.rows,
              // Model and effort belong to the requested engine, even when both support the same level.
              effort: sameEngine && typeof msg.effort === 'string' && msg.effort.length <= 32 ? msg.effort : undefined,
              ...(model ? { model } : {}),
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
            },
            operation.signal,
          ),
        (late) => ctx.releaseLateSession(late, operation),
      )

      if (!ctx.ownsStartup(operation)) {
        ctx.releaseLateSession(session, operation)
        return
      }

      ctx.authenticatedSessionId = session.id
      ctx.authenticatedUser = resolved.userName
      ctx.authenticatedTokenId = resolved.tokenId
      ctx.sessionWsMap.set(session.id, ctx.ws)

      // Track WS by tokenId for tree broadcasts
      if (!ctx.tokenWsMap.has(resolved.tokenId)) ctx.tokenWsMap.set(resolved.tokenId, new Set())
      ctx.tokenWsMap.get(resolved.tokenId)!.add(ctx.ws)

      ctx.ws.send(
        JSON.stringify({
          type: 'session:created',
          ...SESSION_PROTOCOLS,
          inputBytes: INPUT_BUDGET.bytes,
          sessionId: session.id,
          mcpTaskOwner: session.mcpEndpoint?.id,
          codexCollaboration: codexBinding(session)?.agent.collaboration,
          effort: session.effort,
          model: session.model,
          settingsDir: session.settingsDir,
          engine: session.engine ?? 'claude',
          ...(engineChoice?.notice ? { engineNotice: engineChoice.notice } : {}),
        }),
      )
      ctx.publishAttachedState(session, true)
      void sendAgentPreferences(ctx.ws, resolved.tokenId)
      // Send initial tree to this client
      ctx.broadcastTree(resolved.tokenId)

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
        ctx.sendError(ctx.ws, err.message, undefined, undefined, false)
        return
      }
      const errMsg = err instanceof Error ? err.message : String(err)
      errorLog('Failed to create session', { error: errMsg })
      ctx.sendError(
        ctx.ws,
        `Failed to create session: ${errMsg}`,
        err instanceof SessionAdmissionError && err.kind === 'token' ? 4002 : undefined,
        'Max sessions reached',
      )
    }
    return
  } catch (error) {
    if (ctx.ownsStartup(operation))
      ctx.sendError(
        ctx.ws,
        `Session authentication failed: ${error instanceof Error ? error.message : String(error)}. Retry opening the chat.`,
      )
  } finally {
    operation.dispose()
    if (ctx.startup === operation) ctx.startup = undefined
  }
  return
}
