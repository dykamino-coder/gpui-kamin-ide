// What the server's frames act on in a chat tab: the handlers of
// server-frames.ts reach the tab only through this.
import { isAgentEngine } from '@kamin/bridge-contracts/agent-preferences'
import { isCollaborationState } from '@kamin/bridge-contracts/collaboration'
import { switchTimingFields, type EngineSwitchTiming } from '@kamin/bridge-contracts/engine-switch-timing'
import type { ServerMessage } from '@kamin/bridge-contracts/mcp-protocol'
import { turnBounds, workOf } from '../session/stopped-turn.js'
import type { CoreCtx, HandlerCtxHost, HandlerEvents } from './handler-ctx.js'
import type { FrameRules, HandlerCtx, ReadyHandlerCtx, ServerFrame } from './server-frame-types.js'
import { handleServerMessage } from './server-frames.js'
import type { TabSocket } from './session-tab-ports.js'
import type { TabSession } from './tab-session.js'

/** The vocabularies a tab's frames are checked against. */
export const TAB_FRAME_RULES: FrameRules = {
  isAgentEngine,
  isCollaborationState,
  switchTimingFields: (value) => switchTimingFields(value as EngineSwitchTiming | undefined),
}

/** One server frame through the handlers, checked against the tab's vocabularies. */
export function handleTabFrame(msg: ServerFrame, ctx: HandlerCtx): void {
  ctx.rules ??= TAB_FRAME_RULES
  handleServerMessage(msg, ctx as ReadyHandlerCtx)
}

export function tabFrameHost<S extends TabSocket>(tab: TabSession<S>, frame: ServerMessage): HandlerCtxHost {
  const { permissions, engine, history } = tab
  return { port: permissions.host.port, permissions, engine, history, frame, core: coreCtx(tab), events: events(tab) }
}

function coreCtx<S extends TabSocket>(tab: TabSession<S>): CoreCtx {
  const { core, link, start, connection } = tab
  return {
    setState: (state) => tab.setState(state as typeof connection.state),
    terminateSessionWithError: (error, awaitClosed, reason) => tab.failSession(error, awaitClosed, reason),
    holdRefusal: (error) => {
      core.heldRefusal = error
    },
    rejectConfiguration: (error) => {
      link.clearEstablish()
      // Refused because this machine's own snapshot upload failed (the
      // server was restarting, the network dropped): a transient cause on
      // our side, not the user's configuration. Reconnecting uploads the
      // snapshot again and starts with the result, as Retry does, so a
      // sleeping chat does not stay on "Sending" until someone clicks it.
      if (start.hooks.failed) {
        link.scheduleReconnect()
        return
      }
      link.cancelReconnect()
      tab.setState({ ...connection.state, status: 'error', error, nextRetryAt: undefined, retryAttempt: undefined })
    },
    adoptConversationId: (id, revision, sessionId) => core.adopt(id, revision, sessionId),
    scheduleReconnect: () => link.scheduleReconnect(),
    noteRefusal: (error, retry) => {
      core.refused(error, retry)
    },
    noteSessionExit: (code) => core.exited(code),
    pickGoesOn: () => start.goesOn(),
    noteIdentityConfirmed: () => core.confirmed(),
    isIntentionallyDisconnected: () => link.intentional,
    notifyAuthenticated: (historyStarted) => {
      // Only the session that asked a question can take its answer: a new
      // one (a replaced server, an ended session) withdraws the old cards.
      // A reattach keeps them; the server offers its open ones again.
      if (!core.sameSession()) tab.elicitations.withdrawAll()
      core.reattached(historyStarted)
      tab.authenticated()
    },
  }
}

function events<S extends TabSocket>(tab: TabSession<S>): HandlerEvents {
  const { tabId, tabHooks, elicitations, idle, tools } = tab
  return {
    activity: tab.activity,
    consoleOutput: (data, total, screen) => tab.console.output(data, total, screen),
    setSettingsDir: (dir) => {
      tab.settingsDir = dir
    },
    isRendererMuted: () => tab.muted,
    notifyElicitationRequest: (question) => elicitations.asked(question),
    settleElicitation: (requestId) => elicitations.settle(requestId),
    reconcileOpenRequests: (open) => {
      elicitations.reconcile(open.elicitations)
      tools.mcp.reconcile(open.mcpCalls)
    },
    notifySessionTitle: (title) => tabHooks.onSessionTitle?.(tabId, title),
    notifyConversationId: (id, continues) => tabHooks.onConversationId?.(tabId, id, continues),
    settleDeletion: (id, ok, error) => tab.deletion.settle(id, ok, error),
    notifyAgentPreferences: (engine) => tabHooks.onAgentPreferences?.(tabId, engine),
    noteEngines: (engines) => {
      if (engines.length) tabHooks.engines = engines
    },
    trackActivityForIdle: (rawTitle, isWorking, hookDriven) => idle.track(rawTitle, isWorking, hookDriven),
    noteReplayComplete: () => {
      idle.noteReplayComplete()
      tab.left.read()
    },
    noteLiveRows: (rows) => {
      idle.read(turnBounds(rows), workOf(rows))
      tab.left.read(rows)
    },
    withheldRows: (rows) => tabHooks.withheldRows?.(tabId, rows),
    notifyActivity: (working, hookDriven) => {
      tabHooks.onActivity?.(tabId, working, hookDriven)
    },
    handleMcpCall: (msg) => tools.call(msg),
    handleHookExecute: (msg) => {
      void tools.hook(msg, (reply) => tab.send(reply))
    },
  }
}
