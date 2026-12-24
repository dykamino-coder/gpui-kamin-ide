// Restarting a session on the same engine with another model or effort.
import type { WebSocket as WS } from 'ws'
import type { PtySession } from '../types/pty'
import { debugLog } from '../logging'
import { activeSegment, loadManifest, saveManifest } from '../conversation/manifest'
import { engineOrLegacy } from '../engine/engines'
import { sessionClosing } from '../hooks/session-end'
import { forgetEffortChange } from './effort-note'
import { rememberEffortSelection } from './effort-selection'
import { EngineResumeUnsupportedError } from './engine-driver'
import { engineDriver } from './engine-drivers'
import { engineSwitchLaunchContext } from './engine-switch-launch'
import { forgetInstructionsUpdate } from './instruction-note'
import { closeToolNotificationStream } from './mcp-tool-notify'
import { rememberModelSelection } from './model-selection'
import { forgetLiveModelSwitch, recordRestartModelSwitch } from './model-switch-record'
import { sessionCliControl } from './session-cli-control'
import { createSession } from './session-create'
import { retireSessionQueues, type RetiredSubmissions } from './session-exit-queue'
import { closeTerminalQueue } from './session-io'
import { rejectPendingForSession } from './session-mcp-call'
import { sessions } from './session-registry'
import { startOrRestore, type RestartSettings } from './session-restore'
import { finishRetiredSessionHooks } from './session-retire'
import { killPtyAndWait } from './session-stop'
import { destroySession } from './session-teardown'

const retiredSubmissions = new WeakMap<PtySession, RetiredSubmissions>()

/** Submissions retired from a session right before settings-restart teardown. */
export function takeRetiredSubmissions(session: PtySession): RetiredSubmissions {
  const carried = retiredSubmissions.get(session)
  retiredSubmissions.delete(session)
  return carried ?? { moved: [], returned: [] }
}

/**
 * Restart a session with new launch settings. A chat whose native
 * conversation exists resumes it (restartResumed); an empty chat — no
 * conversation yet, or one its engine never wrote — starts afresh on the same
 * engine with the new settings.
 */
export async function restartWithSettings(
  sessionId: string,
  settings: RestartSettings,
  ws: WS,
  userName: string,
  tokenId: string,
): Promise<PtySession> {
  const session = sessions.get(sessionId)
  if (!session) throw new Error('Session not found')
  const driver = engineDriver(engineOrLegacy(session.engine))
  const id = session.cliConversationId
  if (id && (session.conversation || driver.hasNativeConversation?.(session.settingsDir, id) !== false))
    return restartResumed(sessionId, settings, ws, userName, tokenId)
  // The client registered its tools and sent the chat's context once, at
  // create: the fresh start keeps them (a copy, the old session is torn down).
  const carried = {
    registeredTools: [...session.registeredTools],
    registeredResources: [...session.registeredResources],
    registeredResourceTemplates: [...session.registeredResourceTemplates],
    registeredPrompts: [...session.registeredPrompts],
  }
  retiredSubmissions.set(session, retireSessionQueues(session))
  session.isRestarting = true
  destroySession(sessionId, settings.model !== session.model ? 'model_restart' : 'effort_restart')
  await sessionClosing(session).done
  const start = (chosen: RestartSettings) =>
    createSession(ws, userName, tokenId, {
      ...engineSwitchLaunchContext(session.launchConfig),
      ...(session.launchConfig?.permissionMode ? { permissionMode: session.launchConfig.permissionMode } : {}),
      ...(session.launchConfig?.claudePermissionMode
        ? {
            claudePermissionMode: session.launchConfig.claudePermissionMode,
            claudeBypassBeforePlan: session.launchConfig.claudeBypassBeforePlan,
          }
        : {}),
      engine: session.engine,
      cwd: session.cwd,
      cols: 120,
      rows: 40,
      model: chosen.model || undefined,
      effort: chosen.effort || undefined,
      protocolVersion: session.streamProtocol ?? 0,
      host: session.host,
      bearerHash: session.bearerHash,
      carryRegistrations: carried,
    })
  return startOrRestore(start, settings, { model: session.model ?? null, effort: session.effort ?? null })
}

/** Restart a session with a new effort level, resuming its conversation. */
export async function restartWithEffort(
  sessionId: string,
  effort: string,
  ws: WS,
  userName: string,
  tokenId: string,
): Promise<PtySession> {
  const model = sessions.get(sessionId)?.model ?? null
  return restartResumed(sessionId, { model, effort, reason: 'effort' }, ws, userName, tokenId)
}

/** Restart a session with a new model, resuming its conversation. */
export async function restartWithModel(
  sessionId: string,
  model: string,
  ws: WS,
  userName: string,
  tokenId: string,
): Promise<PtySession> {
  const effort = sessions.get(sessionId)?.effort ?? null
  return restartResumed(sessionId, { model, effort, reason: 'model' }, ws, userName, tokenId)
}

/**
 * Kills the current PTY (suppressing exit events) and creates a new session
 * that resumes the same conversation with the new model and effort flags.
 */
async function restartResumed(
  sessionId: string,
  settings: RestartSettings,
  ws: WS,
  userName: string,
  tokenId: string,
): Promise<PtySession> {
  const session = sessions.get(sessionId)
  if (!session) throw new Error('Session not found')
  if (!session.cliConversationId) throw new Error('No conversationId — cannot resume')
  if (engineDriver(engineOrLegacy(session.engine)).resume === 'unsupported')
    throw new EngineResumeUnsupportedError(engineOrLegacy(session.engine))

  const conversationId = session.cliConversationId
  const cwd = session.cwd
  const oldSettingsDir = session.settingsDir
  const { model, effort } = settings
  const modelChanged = !!model && model !== session.model

  debugLog('Restarting session with new settings', { sessionId, model, effort, conversationId })
  // Later respawns would otherwise fall back to the older transcript level or model (a wake, a server restart).
  if (effort && effort !== session.effort) rememberEffortSelection(conversationId, effort)
  if (modelChanged && model) rememberModelSelection(conversationId, model)

  // Mark as restarting so onExit handler doesn't send session:exit
  retiredSubmissions.set(session, retireSessionQueues(session))
  session.isRestarting = true
  // The respawned CLI's system prompt names the current effort and instructions.
  forgetEffortChange(session)
  forgetInstructionsUpdate(session)
  // Keep queued /model notices across effort-only restarts (the model did not
  // change again, so recordRestartModelSwitch will not recreate them).
  if (modelChanged && settings.reason !== 'effort') forgetLiveModelSwitch(session)
  session.outputDebounce?.dispose()
  closeTerminalQueue(session)
  sessionCliControl(session)?.close()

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
  sessionClosing(session, 'restart')
  await killPtyAndWait(session)
  finishRetiredSessionHooks(session, 'restart')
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
  // The segment runs the new model from now on (resume and later switches).
  const manifest = modelChanged && session.conversation ? loadManifest(session.conversation.dir) : null
  if (manifest && model) {
    activeSegment(manifest).model = model
    saveManifest(manifest)
  }
  const previous = {
    model: session.model ?? session.launchConfig?.model ?? null,
    effort: session.effort ?? session.launchConfig?.effort ?? null,
  }
  const undoSwitch =
    modelChanged && model && settings.reason !== 'effort'
      ? await recordRestartModelSwitch(session, previous.model, model)
      : () => {}

  // Create new session with resume + settings, reusing settingsDir so CLI finds JSONL
  const start = (chosen: RestartSettings) =>
    createSession(ws, userName, tokenId, {
      ...session.launchConfig,
      engine: session.engine,
      cwd,
      cols: 120,
      rows: 40,
      resumeConversationId: conversationId,
      model: chosen.model || undefined,
      effort: chosen.effort || undefined,
      reuseSettingsDir: oldSettingsDir,
      // A session an engine switch opened carries that switch's one-shot launch
      // (a transcript attached only by the switch commit, the segment it started):
      // a restart has no commit, so without this its transcript never reached the
      // chat (T4: the turn after an Antigravity model change lost its user row
      // and its receipt stayed unconfirmed).
      deferTranscript: undefined,
      segmentStart: undefined,
      // A conversation's segment restarts as itself (resolved from the manifest).
      ...(session.conversation ? { conversation: session.conversation } : {}),
      bearerHash: session.bearerHash,
      host: session.host,
      // The client registered its MCP tools once, at create; a respawn keeps them.
      carryRegistrations: session,
    })
  // The choice was recorded for later respawns; a failed start takes it back.
  const undo = () => {
    undoSwitch()
    if (effort && effort !== previous.effort && previous.effort)
      rememberEffortSelection(conversationId, previous.effort)
    if (modelChanged && previous.model) rememberModelSelection(conversationId, previous.model)
    if (manifest && previous.model) {
      activeSegment(manifest).model = previous.model
      saveManifest(manifest)
    }
  }
  return startOrRestore(start, settings, previous, undo)
}
