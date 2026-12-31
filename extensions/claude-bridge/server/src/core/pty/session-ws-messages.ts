// The way of a client's message to its handler: what a socket answers at once,
// what waits for a start, an engine switch or a wake, and what is refused with
// its text.
import { warnLog } from '../logging'
import type { ClientToServerMsg } from '../types/ws'
import { publishClaudePermissions } from './claude-permissions'
import { changePermissionMode } from './permission-mode-change'
import { hibernationBlocker } from './session-hibernation'
import { pluginsPending } from './session-plugin-change'
import { isTerminalResponseInput } from './session-input-coordinator'
import { sendToClient } from './session-io'
import { getSession } from './session-manager'
import { showConsole } from './session-use'
import { readClientFrame, sendFrameNow } from './session-wire'
import type { ChatSocket } from './session-ws-chat'
import type { SocketMessage } from './session-ws-context'
import { dispatchSocketMessage } from './session-ws-dispatch'
import { actionInSleep, URGENT_WAKE } from './session-ws-policy'
import { confirmQueued, holdWhileWaiting, returnedBySwitch } from './session-ws-waiting'
import { errorText } from '@kamin/bridge-contracts/error-text'

/** Messages that begin or end a session binding themselves. */
const STARTS = new Set(['session:create', 'session:resume', 'session:end'])

// Preparation can read attachments through the source's workspace executor.
// Its outcomes must settle before the switch can commit; only new commands wait.
const SWITCH_COMPLETIONS = new Set([
  'session:end',
  'mcp:executor-ready',
  'mcp:receipt',
  'mcp:permission-check',
  'mcp:todo-check',
  'mcp:progress',
  'mcp:response',
  'mcp:denied',
  'hook:response',
  'elicitation:response',
])

/** What is read without the chat's engine. A page or a copy of the chat comes from
 *  its file, and the file is there before the engine: a start can take half a minute,
 *  and the page shows a loading cover for as long as the rows above do not come.
 *  The lists of models belong to the account. */
function readsNow(socket: ChatSocket, msg: ClientToServerMsg): boolean {
  if (msg.type === 'engine:models' || msg.type === 'codex:models')
    return !!socket.authenticatedTokenId || typeof msg.token === 'string'
  if (msg.type !== 'jsonl:segment-request' && msg.type !== 'jsonl:download-request') return false
  const { storedTranscript, authenticatedSessionId: id } = socket
  if (!storedTranscript) return !!id && !!getSession(id)?.jsonlWatcher
  // The bounds of a segment are in its index, which a starting chat gets from its session.
  const bounded = msg.type === 'jsonl:segment-request' && msg.paged && !!(msg.fromTs || msg.toTs)
  return !!storedTranscript.reader() && (!bounded || !!socket.sleep.asleep)
}

export async function receiveSocketMessage(socket: ChatSocket, raw: Buffer | string): Promise<void> {
  const { ws, configMailbox, deliveries } = socket
  if (!socket.open) return
  // A refused submission is answered for its message only; unparseable input ends the binding.
  const msg = readClientFrame(ws, raw, socket.authenticatedSessionId, sendToClient)
  if (msg === 'unparseable') return void socket.sendError(ws, 'Invalid JSON')
  if (!msg) return
  // A view of this particular process. Never queue it through a switch or wake.
  if (msg.type === 'session:console-visible') {
    if (socket.bound && msg.sessionId === socket.authenticatedSessionId && typeof msg.visible === 'boolean') {
      const session = getSession(msg.sessionId)
      if (session) showConsole(session, msg.visible)
    }
    return
  }
  // Never waits behind the start: the start waits for it.
  if (msg.type === 'session:config-ready') {
    configMailbox.deliver(
      {
        hookSyncFailed: msg.attachId === undefined ? msg.hookSyncFailed === true : msg.hookSyncFailed !== false,
        codexHookProtocol: msg.codexHookProtocol === 1 ? 1 : undefined,
      },
      msg.attachId,
    )
    return
  }
  if (msg.type === 'session:ping') return void sendFrameNow(ws, { type: 'session:pong' }) // liveness: at once, wakes nothing
  // In arrival order: an answer for an earlier resume is void; one while this resume awaits its token is kept.
  if (msg.type === 'session:resume' || msg.type === 'session:create') configMailbox.reset()
  // Input can beat the deferred idle check. Sleep before reserving its place
  // so it joins the ordinary wake queue, including the delivery receipt.
  if (
    socket.sleep.settled &&
    socket.bound &&
    (msg.type === 'session:submitText' ||
      msg.type === 'session:warm' ||
      (msg.type === 'session:input' && !isTerminalResponseInput(msg.data)))
  ) {
    const session = getSession(socket.authenticatedSessionId!)
    if (session && pluginsPending(session) && !hibernationBlocker(session, Date.now(), 0))
      socket.sleep.hibernate('plugin-change')
  }
  const waited = holdWhileWaiting(socket, msg)
  if (waited === false) return
  deliveries.track(msg)
  try {
    await handleMessage(socket, msg)
  } catch (error) {
    const warning = `The message could not be delivered: ${errorText(error)}. Retry sending it.`
    deliveries.reject(msg, warning)
    warnLog('Socket message failed', { type: msg.type, error: warning })
  } finally {
    deliveries.finish(msg)
    waited?.()
  }
}

async function handleMessage(socket: ChatSocket, msg: ClientToServerMsg): Promise<void> {
  if (msg.type === 'session:change-claude-permission-mode') return changeMode(socket, msg)
  const { sleep } = socket
  if (sleep.asleep && !meetsSleep(socket, msg)) return
  if ((socket.cliPending || sleep.asleep) && msg.type === 'jsonl:subagent-select')
    void socket.openingAgent.select(msg.agentId)
  if (socket.cliPending && msg.type === 'session:submitText' && msg.submissionId) {
    socket.heldForStart.set(msg.submissionId, msg.data)
    confirmQueued(socket, socket.cliPending, msg)
  }
  const place = waits(socket, msg) ? socket.line.take() : undefined
  try {
    // What an earlier message starts (a switch, say) holds the later ones again.
    do if (!(await gatesOpen(socket, msg))) return
    while (place && !stopsStart(socket, msg) && (await place.turn()))
    const handled = dispatchSocketMessage(socket, msg)
    place?.leave()
    await handled
  } finally {
    place?.leave()
  }
}

/** The message goes on only after a start, a switch or a wake. */
function waits(socket: ChatSocket, msg: ClientToServerMsg): boolean {
  const { asleep, waking } = socket.sleep
  if (heldByGate(socket, msg)) return !stopsStart(socket, msg)
  return !!asleep && actionInSleep(msg, asleep.session, !!waking) === 'wake'
}

const heldByGate = (socket: ChatSocket, msg: ClientToServerMsg): boolean =>
  !!socket.engineSwitch && !SWITCH_COMPLETIONS.has(msg.type) && !readsNow(socket, msg)

/** False when the message ends here: answered, refused or remembered. */
async function gatesOpen(socket: ChatSocket, msg: ClientToServerMsg): Promise<boolean> {
  // An earlier waiter can start another switch as the previous gate opens.
  while (heldByGate(socket, msg)) {
    if (stopsStart(socket, msg)) break
    const outcome = await socket.engineSwitch!.catch(() => {})
    if (!socket.open) return false
    if (returnedBySwitch(socket, msg, outcome)) return false
    const lost = socket.restartLost ?? socket.startLost
    if (lost && !socket.authenticatedSessionId && !STARTS.has(msg.type)) {
      socket.deliveries.reject(msg, lost)
      return false
    }
  }
  return !socket.sleep.asleep || passSleep(socket, msg)
}

/** A message for a sleeping chat, before it waits for anything: false when that
 *  was all it does. */
function meetsSleep(socket: ChatSocket, msg: ClientToServerMsg): boolean {
  const { sleep } = socket
  const { session } = sleep.asleep!
  // Focus and cursor reports from the client's terminal answer the stopped
  // CLI; they are not input and must not wake the chat.
  if (msg.type === 'session:input' && isTerminalResponseInput(msg.data)) return false
  const action = actionInSleep(msg, session, !!sleep.waking)
  if (action === 'wake') {
    confirmQueued(socket, session.id, msg)
    // A warm-up it lands on goes to the front.
    if (URGENT_WAKE.has(msg.type)) sleep.promote()
  }
  if (action !== 'warm') return true
  if (!socket.engineSwitch) void sleep.wake(false)
  return false
}

/** What the message does to a chat that is still asleep; true when its handler
 *  can go on. */
async function passSleep(socket: ChatSocket, msg: ClientToServerMsg): Promise<boolean> {
  const { sleep } = socket
  switch (actionInSleep(msg, sleep.asleep!.session, !!sleep.waking)) {
    case 'warm':
      return false
    case 'ignore':
      sleep.remember(msg)
      return false
    case 'pass':
      return true
    case 'release':
      await sleep.release(msg.type)
      return socket.open
    case 'wake':
      return wakeFor(socket, msg)
  }
}

/** The chat wakes for the message, or goes on with another engine picked meanwhile. */
async function wakeFor(socket: ChatSocket, msg: ClientToServerMsg): Promise<boolean> {
  const { sleep } = socket
  while (sleep.asleep) {
    const outcome = await (socket.engineSwitch ?? sleep.wake(URGENT_WAKE.has(msg.type)))
    if (!socket.open || returnedBySwitch(socket, msg, outcome)) return false
    // A pick of another engine may have stopped this wake: the message then waits for that one.
    if (outcome === false && !socket.engineSwitch) break
  }
  if (!sleep.asleep && socket.authenticatedSessionId) return true
  socket.deliveries.reject(msg, socket.startLost ?? 'The chat could not wake. Retry opening the chat.')
  return false
}

/** A pick of another engine does not wait for the engine it leaves to start. */
const stopsStart = (socket: ChatSocket, msg: ClientToServerMsg): boolean =>
  msg.type === 'session:switch-engine' && socket.engineSwitch === socket.startGate

/** Claude takes some permission modes only at its start: the chat then sleeps
 *  and wakes in the new one. */
async function changeMode(
  socket: ChatSocket,
  msg: SocketMessage<'session:change-claude-permission-mode'>,
): Promise<void> {
  const { ws, sleep } = socket
  const id = socket.authenticatedSessionId
  if (!id || msg.sessionId !== id) return
  const session = getSession(id)
  const isCurrent = () =>
    !!session && session.ws === ws && socket.sessionWsMap.get(id) === ws && getSession(id) === session && sleep.settled
  if (!session || !isCurrent()) {
    sendToClient(ws, {
      type: 'session:claude-permissions',
      sessionId: id,
      available: [],
      reason: 'The selected chat is not available for a mode change.',
    })
    return
  }
  await changePermissionMode(session, msg.mode, {
    isCurrent,
    restart: async () => {
      if (sleep.hibernate('permission-change')) await sleep.wake(true)
      else publishClaudePermissions(session, 'The chat changed before it could restart.')
    },
  })
}
