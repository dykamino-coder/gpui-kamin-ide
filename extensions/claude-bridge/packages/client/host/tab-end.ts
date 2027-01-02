// How a chat tab leaves its session: a disconnect, a rebind, the end of the
// chat, and an error the server ends it with.
import { writeFrame } from '../transport/frames.js'
import { UPDATE_CLOSE_CODE } from '../transport/policy.js'
import { SOCKET_CONNECTING, SOCKET_OPEN } from '../transport/socket.js'
import type { SentRecord } from '../session/sent-record.js'
import { CLOSED_WARNING } from '../session/outbox.js'
import { waitForSessionClosed } from './session-close.js'
import type { TabSocket } from './session-tab-ports.js'
import type { TabSession } from './tab-session.js'

/** The app ends: `closed` by the person, whose agents end with it, or to restart for an `update`. */
export type Leaving = 'closed' | 'update'
export interface DisconnectOptions { reconnecting?: boolean; endSession?: boolean; linger?: boolean; acknowledged?: boolean; leaving?: Leaving | undefined }

export function disposeTab<S extends TabSocket>(tab: TabSession<S>, opts: Pick<DisconnectOptions, 'endSession' | 'leaving'>): void {
  if (tab.disposed) return
  const { core } = tab
  tab.disposed = true
  core.desk.returnHeld(CLOSED_WARNING)
  if (core.handoffWait) core.handoff.end([], false)
  tab.commands.dispose()
  tab.stored.close()
  tab.disconnect(opts)
  core.handoffWait = undefined
  tab.history.clearJsonlCache()
}

export function disconnectTab<S extends TabSocket>(tab: TabSession<S>, asked: DisconnectOptions): void {
  const { link, history, core } = tab
  const closed = asked.leaving === 'closed'
  const opts = closed ? { ...asked, endSession: true } : asked
  history.download.dispose()
  const terminal = opts.endSession || tab.disposed
  let waitingForClose = false
  link.halt()
  const retryingSync = tab.start.hooks.cancel(opts.reconnecting && !terminal)
  tab.hibernating = false

  if (tab.ws && opts.endSession && !opts.acknowledged && tab.ws.readyState === SOCKET_OPEN) {
    const session = core.handoffWait?.sessionId ?? tab.connection.state.sessionId
    // An app that closes keeps its journal: the next start asks the server what became of each message.
    const recover = !closed && tab.disposed && session && tab.endsWithReceipt && opts.linger !== false
      ? tab.tabHooks.closingQueue?.(tab.tabId, session) : undefined
    let sent = true
    try {
      if (!core.handoffWait) writeFrame(tab.ws, { type: 'session:end', ...(recover && { handoff: true }), ...(closed && { leaving: true }) })
    } catch {
      sent = false
      recover?.([])
    }
    // Continue the relay until the server acknowledges all SessionEnd work.
    if (sent && tab.endsWithReceipt && opts.linger !== false) {
      const { mirror, mirrorHead } = history
      waitingForClose = true
      waitForSessionClosed(link.release()!, (msg, send) => tab.tools.hook(msg, send),
        (msg) => {
          if (msg.type === 'jsonl:entries' && msg.entries && mirrorHead) void mirror?.append(msg.entries as SentRecord[], mirrorHead)
        }, () => { void mirror?.close() }, recover ? session : core.handoffWait?.sessionId, recover)
    }
  }
  // The link stops hearing the socket before closing it, so its close does not
  // reconnect. The transport keeps its own error listener: close() of a
  // CONNECTING socket emits 'error', which must never reach the process
  // (uncaughtException, "Extension crashed" on the warm-pool start race).
  link.teardown(opts.leaving === 'update' ? UPDATE_CLOSE_CODE : undefined)

  // A temporary disconnect still owes the renderer its final entries.
  if (tab.disposed && opts.endSession) history.batcher.clear()
  else {
    history.batcher.flushMain()
    history.batcher.flushSubagent()
  }

  // A transient disconnect keeps the mirror. SessionEnd owns it until its last write.
  if (terminal && !waitingForClose) void history.mirror?.close()
  if (terminal) {
    // A pending idle notice ends with its session: "Session finished" must not
    // come for a tab already closed.
    tab.idle.dispose()
    tab.ports.shells.disposeAll(tab.tabId)
    tab.renewTodos()
  }
  tab.tools.mcp.detached(!!terminal)
  // The attempt count stays: connect() on a live socket comes through here, and
  // a reset made the backoff an endless 1 s loop when the CLI dies at its start.
  // The link's stability timer resets it, or the user's own end of the session.
  if (opts.endSession) link.attempt = 0
  if (retryingSync) tab.enterState({ status: 'disconnected' })
  else tab.setState({ status: 'disconnected' })
  if (!opts.reconnecting) history.asks.left()
  if (opts.endSession) tab.stored.sessionEnded()
}

/** `session:error` is a fatal lifecycle/protocol failure. Close our socket as
 * a safeguard even when connected to an older server that only sent the
 * frame but forgot to close; the normal close path schedules reattach. */
export function failTabSession<S extends TabSocket>(tab: TabSession<S>, error: string, awaitClosed: boolean,
  engineRefusal?: import('../session/engine-description.js').EngineRefusalKind): void {
  const { link, ws } = tab
  // A server waiting for configuration can time out before the next upload.
  // Keep that failure through the redial. A held refusal still takes priority.
  const retryingSync = tab.start.hooks.cancel(!tab.core.heldRefusal && !engineRefusal)
  if (retryingSync) tab.setState({ status: 'connecting', error })
  else tab.setState({ ...tab.connection.state, status: 'error', error, engineRefusal })
  // The server stops the CLI after this error and still relays its SessionEnd
  // here; it ends with session:closed. Only a server that announced the
  // protocol promises that message; any other keeps the immediate close.
  if (awaitClosed && tab.endsWithReceipt && ws?.readyState === SOCKET_OPEN) {
    waitForSessionClosed(link.release()!, (msg, send) => tab.tools.hook(msg, send), () => {},
      // The person may have opened the chat again meanwhile.
      () => { if (!link.socket) link.scheduleReconnect() })
    return
  }
  if (ws && (ws.readyState === SOCKET_OPEN || ws.readyState === SOCKET_CONNECTING)) {
    ws.close(1011, 'Session error')
    return
  }
  link.scheduleReconnect()
}
