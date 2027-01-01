// Idle hibernation of the chat on one socket (session-hibernation.ts decides
// when). While asleep the chat has no CLI; the next message that needs one
// wakes it.
import { captureSleepingSessionEnd, NO_SESSION_END } from '../hooks/sleeping-session-end'
import { EngineDisabledError } from '../engine/engine-enablement'
import { errorLog } from '../logging'
import type { SleepReason } from '../logging/lifecycle-fields'
import { lifecycleLog } from '../logging/lifecycle'
import type { PtySession } from '../types/pty'
import type { ClientToServerMsg } from '../types/ws'
import { retryOpening, sendActionError } from './session-error'
import { acquireWakeSlot, promoteWake, registerHibernationHandle, type WakeTicket } from './session-hibernation'
import { sendToClient } from './session-io'
import { getSession, hibernateSession } from './session-manager'
import { lockConversation } from './session-resume-lock'
import { startupStep, withSessionStartup } from './session-startup'
import { endUnlessContinued, sleepingChat, wakeConversationSession, type SleepingChat } from './session-wake'
import type { ChatSocket } from './session-ws-chat'
import { hibernationFrame } from './session-ws-policy'
import { publishAttachedState, untilChatTakesInput } from './session-ws-ready'
import { type Asleep, rememberInSleep, sleepDetails } from './session-ws-sleep-state'
import { sessionSockets } from './session-ws-sockets'
import { bindWokenSession } from './session-ws-wake-binding'
import { errorText } from '@kamin/bridge-contracts/error-text'

export class SocketSleep {
  asleep: Asleep | null = null
  /** The wake in flight: its pool ticket is promoted when a message arrives
   *  for a chat that was only warming up. */
  waking: { ticket: WakeTicket; run: Promise<boolean> } | null = null
  private readonly handle: ReturnType<typeof registerHibernationHandle>

  constructor(private readonly socket: ChatSocket) {
    this.handle = registerHibernationHandle({
      awakeSessionId: () => (this.settled && socket.bound ? socket.authenticatedSessionId : null),
      hibernate: (reason) => this.hibernate(reason),
      pluginWait: (sessionId, pluginsPending) =>
        sendToClient(socket.ws, { type: 'session:activity', sessionId, hookDriven: true, pluginsPending }),
    })
    socket.ws.once('close', this.handle)
  }

  /** The chat's binding changed: its idle deadline follows it. */
  refresh(): void {
    this.handle.refresh()
  }

  /** Nothing starts, wakes or switches here. */
  get settled(): boolean {
    return !this.asleep && !this.socket.startup && !this.socket.engineSwitch
  }

  hibernate(reason: SleepReason): boolean {
    const { socket } = this
    const id = socket.authenticatedSessionId
    const session = id ? getSession(id) : undefined
    if (!id || !session || !this.settled || socket.socketGone || !socket.bound) return false
    lifecycleLog('session_hibernate', sleepDetails(session, reason))
    sessionSockets.delete(id)
    const { cols, rows } = session.pty
    const pendingEnd = captureSleepingSessionEnd(session, () => socket.ws)
    this.asleep = { session: sleepingChat(session), done: hibernateSession(id), cols, rows, pendingEnd }
    this.refresh()
    if (reason === 'plugin-change') void this.wake(false, session.lastActivityAt)
    else this.tell(id, 'asleep')
    return true
  }

  fallAsleep(session: SleepingChat, show: () => void): void {
    const { cols = 120, rows = 40 } = session.launchConfig ?? {}
    this.asleep = { session, done: Promise.resolve(), cols, rows, pendingEnd: NO_SESSION_END }
    this.socket.authenticatedSessionId = session.id
    show()
    this.tell(session.id, 'asleep')
  }

  /** The socket is gone: true if a sleeping chat ended with it. */
  leave(): boolean {
    const sleeping = this.asleep
    if (!sleeping) return false
    this.forget()
    endUnlessContinued(sleeping)
    return true
  }

  /** A new chat or an explicit end on this socket: the sleeping chat now
   *  actually ends, so its deferred SessionEnd hooks run once. */
  async release(by: ClientToServerMsg['type']): Promise<void> {
    const sleeping = this.asleep!
    const reason = by === 'session:end' ? 'explicit_end' : by === 'session:create' ? 'replace_start' : 'replace_resume'
    await withSessionStartup(undefined, async (signal) => {
      await startupStep(signal, 'Finishing sleeping session', () => sleeping.done)
      await startupStep(signal, 'Running session end hooks', () => sleeping.pendingEnd.run(reason))
    })
    if (this.asleep === sleeping) this.forget()
  }

  remember(msg: ClientToServerMsg): void {
    rememberInSleep(this.asleep!, msg)
  }

  promote(): void {
    if (this.waking) promoteWake(this.waking.ticket)
  }

  wake(urgent: boolean, idleSince?: Date): Promise<boolean> {
    const { socket } = this
    const ticket: WakeTicket = { urgent }
    const run = this.start(this.asleep!, ticket, idleSince)
    socket.engineSwitch = run
    this.waking = { ticket, run }
    void run.finally(() => {
      if (socket.engineSwitch === run) socket.engineSwitch = null
      if (this.waking?.run === run) this.waking = null
    })
    return run
  }

  private async start(sleeping: Asleep, ticket: WakeTicket, idleSince?: Date): Promise<boolean> {
    const { socket } = this
    const old = sleeping.session
    const operation = socket.beginStartup('replace_resume')
    const { signal } = operation
    const started = Date.now()
    let release: (() => void) | undefined
    let unlock: (() => void) | undefined
    let woken: { session: PtySession; reused: boolean } | undefined
    /** A session started for a socket that wants it no more. */
    const drop = (late: typeof woken) => {
      if (late && !late.reused) socket.releaseLateSession(late.session, operation)
    }
    // Replacing launch plugins is maintenance, not a turn or a new idle interval.
    if (!idleSince) this.tell(old.id, 'waking')
    try {
      // An engine switch on another socket may be moving the chat: the wake joins it there.
      unlock = await lockConversation(socket.resumeLocks, old.tokenId, old, signal)
      release = await startupStep(
        signal,
        'Waiting for a wake slot',
        () => acquireWakeSlot(undefined, ticket, signal),
        (late) => late(),
      )
      const slotAt = Date.now()
      await startupStep(signal, 'Stopping sleeping session', () => sleeping.done)
      if (!socket.ownsStartup(operation)) return false
      woken = await startupStep(
        signal,
        'Waking session',
        () => wakeConversationSession(socket.ws, socket.authenticatedUser!, old, sleeping.cols, sleeping.rows, signal),
        drop,
      )
      unlock() // from here others find the session
      const spawnedAt = Date.now()
      // The slot is held until the CLI takes input: a CLI boot is CPU-bound
      // well past the spawn, and twenty at once would all finish late.
      // Messages that woke the chat wait until the CLI takes input the normal
      // way; delivered earlier they would fall back to terminal typing.
      if (socket.ownsStartup(operation)) await untilChatTakesInput(woken.session, signal)
      if (!socket.ownsStartup(operation)) {
        drop(woken)
        return false
      }
      if (idleSince && !ticket.urgent && !woken.reused) woken.session.lastActivityAt = idleSince
      this.awake(sleeping, woken)
      // Phases: pool wait, server-side start (teardown wait, settings,
      // MCP endpoint, spawn), CLI boot until its input channel is up.
      const now = Date.now()
      lifecycleLog('session_wake', {
        sessionId: woken.session.id,
        waitedMs: now - started,
        urgent: ticket.urgent,
        slotMs: slotAt - started,
        startMs: spawnedAt - slotAt,
        bootMs: now - spawnedAt,
      })
      return true
    } catch (err) {
      const created = !!woken && !woken.reused
      if (created) {
        operation.abort()
        drop(woken)
      }
      if (socket.ownsStartup(operation)) this.failed(sleeping, created, err)
      return false
    } finally {
      unlock?.()
      release?.()
      operation.dispose()
      if (socket.startup === operation) socket.startup = undefined
      this.refresh()
    }
  }

  /** Another client runs the chat: this one goes on there. */
  join(live: PtySession): void {
    this.awake(this.asleep!, { session: live, reused: true })
  }

  /** The chat goes on in a session that is not its wake (an engine switch). */
  moved(): void {
    this.socket.openingAgent.stop()
    this.asleep = null
  }

  show(): void {
    if (this.asleep) this.tell(this.asleep.session.id, 'asleep')
  }

  private awake(sleeping: Asleep, { session: fresh, reused }: { session: PtySession; reused: boolean }): void {
    const { socket } = this
    sleeping.pendingEnd.cancel()
    socket.openingAgent.stop()
    this.asleep = null
    socket.authenticatedSessionId = fresh.id
    socket.authenticatedTokenId = sleeping.session.tokenId
    bindWokenSession(socket.liveAttach, fresh, sleeping.session, reused)
    this.tell(fresh.id, 'awake')
    publishAttachedState(fresh)
  }

  private failed(sleeping: Asleep, created: boolean, err: unknown): void {
    const { socket } = this
    const { id: sessionId } = sleeping.session
    const error = errorText(err)
    errorLog('Session wake failed', { sessionId, error })
    socket.startLost = retryOpening('The chat could not wake', err)
    // A message that comes back brings the reason with it.
    const told = socket.heldForStart.size > 0
    socket.returnHeldForStart(socket.startLost)
    // It stays to be read, and to go on with another engine. What asked for the wake
    // is refused with the reason; a warm-up asked for nothing.
    if (err instanceof EngineDisabledError) return this.show()
    if (!told) sendActionError(socket.ws, socket.startLost)
    // A new CLI that did start ends with hooks of its own.
    if (created) sleeping.pendingEnd.cancel()
    else endUnlessContinued(sleeping)
    this.forget()
    // The client's ordinary path for a dead CLI: it resumes the chat.
    sendToClient(socket.ws, { type: 'session:exit', code: -1, sessionId })
  }

  private forget(): void {
    this.asleep = null
    this.socket.authenticatedSessionId = null
  }

  private tell(sessionId: string, state: 'asleep' | 'waking' | 'awake'): void {
    sendToClient(this.socket.ws, hibernationFrame(sessionId, state))
  }
}
