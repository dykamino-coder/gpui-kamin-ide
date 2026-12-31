// The parts of a chat tab that know nothing of it: what each one is given
// instead of the tab.
import { capabilitiesOf } from '@kamin/bridge-contracts/engine-capabilities'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import { approvedPlanMessage, rejectedPlanMessage } from '@kamin/bridge-contracts/plan-approval'
import { KNOWN_ENGINES, LEGACY_ENGINE } from '@kamin/bridge-contracts/types'
import { asked } from '../session/asked-calls.js'
import { TabEngine } from '../session/tab-engine.js'
import { TabPermissions } from '../session/tab-permissions.js'
import { newId } from '../session/util.js'
import { SOCKET_OPEN } from '../transport/socket.js'
import { ChatHistoryStore } from './chat-history-store.js'
import { ConversationDeletion } from './deletion.js'
import { TabElicitations } from './elicitations.js'
import type { TabSocket } from './session-tab-ports.js'
import { TabConnection } from './tab-connection.js'
import { TabConsole } from './tab-console.js'
import type { TabSession } from './tab-session.js'

export function tabConnection<S extends TabSocket>(tab: TabSession<S>): TabConnection {
  return new TabConnection(tab.ports.generation, {
    id: tab.tabId,
    view: tab.window,
    uploadFailed: () => !!tab.start.hooks.notice && tab.start.hooks.failed,
    uploadNotice: () => tab.start.hooks.notice,
    status: (status) => tab.tabHooks.onStatus?.(tab.tabId, status),
  })
}

export function tabConsole<S extends TabSocket>(tab: TabSession<S>): TabConsole {
  return new TabConsole({
    tabId: () => tab.tabId,
    send: (frame) => tab.send(frame),
    toViews: (...frame) => emitPageEvent(tab.window.webContents, 'pty-output', ...frame),
  })
}

export function tabElicitations<S extends TabSocket>(tab: TabSession<S>): TabElicitations {
  const { tabId, tabHooks } = tab
  return new TabElicitations({
    send: (frame) => tab.send(frame),
    asked: (question) => tabHooks.onElicitationRequest?.(tabId, question),
    resolved: (requestId, closed) => {
      tabHooks.onElicitationResolved?.(tabId, requestId)
      try {
        emitPageEvent(tab.window.webContents, 'elicitation-resolved', tabId, { requestId, ...(closed ? { closed } : {}) })
      } catch {
        // A detached view reconciles its cards on its next catch-up.
      }
    },
    plans: {
      previousPermission: () => tab.permissions.codexCollaboration?.selected === 'plan'
        ? tab.permissions.getPermissionSelection()?.beforePlan?.workspace : undefined,
      conversation: () => tab.identity.conversationId,
      ...(tabHooks.submitMessage && { saveDecision: async (id: string, plan: string, approve: boolean, mode: unknown) => {
        const { permissions } = tab
        const chat = tab.identity.conversationId
        const before = permissions.getPermissionSelection()?.beforePlan
        const pick = typeof mode === 'string' && mode !== 'plan'
        const text = approve ? approvedPlanMessage(plan, pick || !!before) : rejectedPlanMessage(plan)
        if (!chat || !tabHooks.submitMessage) return false
        return tabHooks.submitMessage(tabId, text, 'plan-' + id, () => {
          if (approve && tab.identity.conversationId === chat && !tab.disposed &&
              tab.elicitations.has(id) && permissions.getPermissionSelection()?.beforePlan === before) {
            if (!(pick && permissions.selectPermissionMode(mode))) permissions.finishPlanMode()
          }
        }, approve ? (pick ? mode : 'previous') : undefined)
      } }),
      approve: (plan, mode) => {
        const { permissions } = tab
        const inPlan = !!permissions.getPermissionSelection()?.beforePlan
        const left = typeof mode === 'string' && mode !== 'plan' && permissions.selectPermissionMode(mode)
        if (!left) permissions.finishPlanMode()
        return tab.submitText(approvedPlanMessage(plan, left || inPlan), newId())
      },
      reject: (plan) => tab.submitText(rejectedPlanMessage(plan), newId()),
      hold: (requestId, plan, withdraw) => tab.left.hold(requestId, asked('plan', { plan }), withdraw),
      show: (card) => emitPageEvent(tab.window.webContents, 'elicitation-request', tabId, card),
      undelivered: (requestId) => {
        const reason = 'The chat is not connected yet. Answer again in a moment.'
        emitPageEvent(tab.window.webContents, 'question-undelivered', tabId, { requestId, kind: 'elicitation', reason })
      },
    },
  })
}

export function tabDeletion<S extends TabSocket>(tab: TabSession<S>): ConversationDeletion {
  return new ConversationDeletion({
    ready: () => tab.ws?.readyState === SOCKET_OPEN && tab.connection.authenticated,
    request: (conversationId) => tab.core.sendRaw({ type: 'session:delete-data', conversationId }),
  })
}

export function tabPermissions<S extends TabSocket>(tab: TabSession<S>, permission: unknown, selection: unknown, resumed: boolean): TabPermissions {
  const { tabId, tabHooks, window } = tab
  const { calls, permissions } = tab.tools.mcp
  return new TabPermissions({
    autoAskStoredWithoutOrigin: (engine) => capabilitiesOf(engine)?.autoAskStoredWithoutOrigin === true,
    port: {
      send: (msg) => tab.send(msg),
      sessionId: () => tab.connection.state.sessionId,
      engine: () => tab.engine.getEngine(),
      window: () => window,
      tabId: () => tabId,
      publishState: () => tab.connection.publishState(),
    },
    authenticated: () => tab.connection.authenticated,
    engineModes: () => tab.engine.engineModes(),
    engines: () => tabHooks.engines,
    conversationId: () => tab.identity.conversationId,
    sendRaw: (msg) => tab.core.sendRaw(msg),
    pendingMcpCalls: calls,
    pendingPermissions: permissions,
    workspaceChanged: (mode) => tabHooks.onWorkspacePermission?.(tabId, mode),
    infoChanged: () => tabHooks.onSessionInfo?.(tabId),
  }, tab.config, permission, selection, resumed)
}

export function tabEngine<S extends TabSocket>(tab: TabSession<S>): TabEngine {
  const { tabHooks, permissions } = tab
  return new TabEngine({
    legacyEngine: LEGACY_ENGINE,
    knownEngines: KNOWN_ENGINES,
    port: permissions.host.port,
    permissions,
    get config() { return tab.config },
    set config(value) { tab.config = value },
    authenticated: () => tab.connection.authenticated,
    socketOpen: () => tab.ws?.readyState === SOCKET_OPEN,
    identityHeld: () => !!tab.identity.hold,
    pendingNewConversation: () => tab.identity.pendingNewConversation,
    conversationId: () => tab.identity.conversationId,
    engines: () => tabHooks.engines,
    basePrompt: () => tabHooks.getBasePrompt?.(tab.config.cwd),
    entries: () => tab.history.cachedJsonlEntries,
    infoChanged: (effort, model) => tabHooks.onSessionInfo?.(tab.tabId, effort, model),
    picked: () => tabHooks.enginePicked?.(tab.tabId),
    settled: () => tabHooks.engineSettled?.(tab.tabId),
    openAsleep: () => tab.start.openAsleep(),
    look: (engine) => tab.start.look(engine),
  }, tab.config)
}

export function tabHistory<S extends TabSocket>(tab: TabSession<S>): ChatHistoryStore {
  const { permissions } = tab
  return new ChatHistoryStore({
    port: permissions.host.port,
    permissions,
    state: () => tab.connection.state,
    conversationId: () => tab.identity.conversationId,
    identityHeld: () => !!tab.identity.hold,
    disposed: () => tab.disposed,
    rendererMuted: () => tab.muted,
    socket: () => tab.ws,
    todos: () => tab.todos,
    sendRaw: (msg) => tab.core.sendRaw(msg),
    replayHandoff: () => tab.core.desk.handoff.replay(),
    askStored: (request) => tab.stored.ask(request),
    partial: () => tab.stored.partial,
  })
}
