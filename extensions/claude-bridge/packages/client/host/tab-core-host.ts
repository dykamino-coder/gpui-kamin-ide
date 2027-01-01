// A chat tab's side of the session protocol (SessionCore): how its states,
// notices and records show.
import type { ServerMessage } from '@kamin/bridge-contracts/mcp-protocol'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import { draftOf } from '@kamin/bridge-contracts/workspace-draft'
import type { CoreHost } from '../session/core-host.js'
import { RESUME_NOT_FOUND } from '../session/resume-not-found.js'
import { socketError } from '../session/transport-failure.js'
import { sessionEndpoint } from '../transport/endpoint.js'
import { SESSION_TAKEN_CLOSE_CODE } from '../transport/policy.js'
import { SOCKET_OPEN } from '../transport/socket.js'
import { peerClosedState, retryingState, terminalClose } from './connection-state.js'
import type { TabSocket } from './session-tab-ports.js'
import type { TabSession } from './tab-session.js'

export function tabCoreHost<S extends TabSocket>(tab: TabSession<S>): CoreHost<S, ServerMessage> {
  const { tabId, connection, history } = tab
  const { notices } = tab.ports
  const views = tab.window.webContents
  const leavingConversation = () => {
    tab.engine.unsentEffort = undefined
    tab.engine.unsentPick = tab.engine.sentPick = null
  }
  return {
    label: `tab ${tabId}`,
    endpoint: () => sessionEndpoint(tab.config.serverUrl),
    connect: () => tab.core.connect(),
    disposed: () => tab.disposed,
    sessionId: () => connection.state.sessionId,
    authenticated: () => connection.authenticated,
    connecting: () => {
      tab.stored.close()
      tab.setState({ status: 'connecting', transportFailure: connection.state.transportFailure })
    },
    // Its close, or the retry itself, follows: the views see a chat that reconnects.
    socketError: (error) => tab.setState({ ...socketError(error), status: 'connecting' }),
    opened: (sock) => (tab.ports.opened?.(sock, tabId), tab.socketOpened(sock)),
    start: (sock) => void tab.start.begin(sock),
    dispatch: (msg) => {
      const act = () => tab.dispatchMessage(msg)
      if (tab.tabHooks.oneStep) tab.tabHooks.oneStep(act)
      else act()
    },
    socketClosed: () => (tab.start.hooks.cancel(!tab.link.intentional), tab.turn.dropped(), history.download.dispose()),
    disconnected: () => tab.setState({ status: 'disconnected' }),
    peerClosed: (code, reason) => {
      if (code === SESSION_TAKEN_CLOSE_CODE) {
        tab.elicitations.taken()
        tab.tools.mcp.taken()
      }
      // The retry, or what holds it, is said right after. A «disconnected» in
      // between refused a message that only has to wait (INC-2026-0378).
      tab.enterState(peerClosedState(code, reason, connection.state))
    },
    retrying: (plan) => tab.setState(retryingState(plan, connection.state)),
    mayRedial: () => !!tab.config.token,
    terminal: terminalClose,
    tick: () => tab.tools.mcp.announce(),
    // The session is what it was: only nothing gets through now.
    silent: (silent) => tab.setState({ ...connection.state, transportFailure: silent ? 'timeout' : undefined }),
    showHeld: (error, code) => tab.setState({
      status: 'error', error, closeCode: code ?? connection.state.closeCode,
      engineRefusal: code === undefined ? connection.state.engineRefusal : undefined,
    }),
    showParked: (identityHeld) =>
      tab.setState({ status: 'error', resumeNotFound: identityHeld, error: 'Resume keeps failing — choose Retry or Start new conversation' }),
    showNotFound: () => tab.setState({ status: 'error', resumeNotFound: true, error: RESUME_NOT_FOUND }),
    // An explicit way out instead of silently rebinding the tab (resume-notice.ts).
    offerChoice: (reason) =>
      notices.offerChoice(tabId, reason, {
        startNew: () => tab.core.chooseNewConversation(),
        retry: () => tab.core.retryStoredConversation(),
      }),
    closeChoice: () => notices.closeChoice(tabId),
    leavingConversation,
    conversationReset: (kind) => {
      // The new session's records must not land in the stored conversation's
      // mirror file. close(), not reset(): the stored local copy stays intact.
      if (kind === 'not-found') {
        if (history.mirror) void history.mirror.close()
        history.mirror = null
        history.mirrorHead = null
        return
      }
      tab.renewTodos()
      // The old transcript goes at once, before any early return (O4). An
      // initially empty transcript may never emit a compacted status:
      // the reset itself is the boundary, before deferred records.
      history.resetForNewConversation(kind !== 'continued')
      if (kind === 'started-new') {
        tab.tabHooks.onConversationId?.(tabId, null)
        emitPageEvent(views, 'bridge:console-reset', tabId)
        return
      }
      if (kind === 'changed') leavingConversation()
    },
    adopted: () => history.ensureMirror(),
    switchedConversation: (id, continues) => tab.tabHooks.onConversationId?.(tabId, id, continues),
    detached: (id) => tab.tabHooks.onDetachedConversation?.(tabId, id),
    disconnect: (opts) => tab.disconnect(opts),
    rebinding: () => {
      tab.hibernating = false
    },
    desk: {
      emit: (update) => emitPageEvent(views, 'session:submission', tabId, update),
      keep: (id, text, drafts) =>
        tab.restores.note(
          id,
          drafts.map((draft) => draftOf(draft)).find(Boolean) ?? { draft: { text, attachments: [] }, unrestored: [] },
        ),
      resubmit: (text, id, original) => void tab.submitText(text, id, original),
      closed: () => tab.disposed,
      ready: () => connection.authenticated && tab.ws?.readyState === SOCKET_OPEN && !tab.start.hooks.pending,
    },
  }
}
