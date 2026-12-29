// Messages that wait for a start, an engine switch or a wake: their order, their
// share of the input budget, and what the person is told about them meanwhile.
import { randomUUID } from 'node:crypto'
import type { ClientToServerMsg } from '../types/ws'
import { sendActionError } from './session-error'
import { inputBudget } from './session-input-budget'
import { isTerminalResponseInput } from './session-input-coordinator'
import { sendToClient } from './session-io'
import { getSession } from './session-manager'
import type { ChatSocket } from './session-ws-chat'

/** The waiting messages of one socket go on in the order they came. */
export class WaitingLine {
  private last: { gone: Promise<void> } | null = null

  take(): { turn(): Promise<boolean> | false; leave(): void } {
    let before = this.last
    let left!: () => void
    const mine = { gone: new Promise<void>((resolve) => (left = resolve)) }
    this.last = mine
    return {
      /** False: the earlier ones are gone. True: they are now, after a wait. */
      turn: () => {
        if (!before) return false
        const { gone } = before
        before = null
        return gone.then(() => true)
      },
      leave: () => {
        if (this.last === mine) this.last = null
        left()
      },
    }
  }
}

const FOR_PICKED_ENGINE = new Set([
  'session:submitText',
  'session:input',
  'session:change-model',
  'session:change-effort',
  'session:codex-collaboration',
])

/** Input waiting for a wake or switch reserves its budget first or goes back
 *  to the client with the reason (false). */
export function holdWhileWaiting(socket: ChatSocket, msg: ClientToServerMsg): (() => void) | false | undefined {
  if (msg.type !== 'session:submitText' && msg.type !== 'session:input') return undefined
  const { asleep } = socket.sleep
  if (!asleep && !socket.engineSwitch) return undefined
  if (msg.type === 'session:input' && isTerminalResponseInput(msg.data)) return undefined
  const id = socket.authenticatedSessionId
  const owner = asleep?.session ?? (id ? getSession(id) : undefined)
  if (!owner) return undefined
  const budget = inputBudget(owner)
  const text = typeof msg.data === 'string' ? msg.data : ''
  if (msg.type === 'session:input') {
    const reserved = budget.reserve(Buffer.byteLength(text))
    if (typeof reserved !== 'string') return reserved.release
    sendActionError(socket.ws, reserved)
    return false
  }
  const key = `waiting:${msg.submissionId ?? randomUUID()}`
  const refused = budget.hold(key, text)
  if (!refused) return () => budget.settle(key)
  if (msg.submissionId)
    sendToClient(socket.ws, {
      type: 'session:submission',
      sessionId: owner.id,
      id: msg.submissionId,
      text,
      state: 'cancelled',
      rejected: true,
      cancelable: false,
      warning: refused,
      createdAt: Date.now(),
    })
  else sendActionError(socket.ws, refused)
  return false
}

/** The message is confirmed at once; it waits in order for the CLI. */
export function confirmQueued(socket: ChatSocket, sessionId: string, msg: ClientToServerMsg): void {
  if (msg.type !== 'session:submitText' || !msg.submissionId) return
  sendToClient(socket.ws, {
    type: 'session:submission',
    sessionId,
    id: msg.submissionId,
    text: msg.data,
    state: 'queued',
    cancelable: false,
    createdAt: Date.now(),
  })
}

/** The person sent it to the engine they had picked. That one did not take the
 *  chat, so the message goes back to them, not to the engine they were leaving. */
export function returnedBySwitch(socket: ChatSocket, msg: ClientToServerMsg, outcome: unknown): boolean {
  const refused = outcome && typeof outcome === 'object' && (outcome as { refused?: string }).refused
  if (!refused || !FOR_PICKED_ENGINE.has(msg.type)) return false
  if (msg.type === 'session:input' && isTerminalResponseInput(msg.data)) return false
  socket.deliveries.reject(msg, `The chat stayed on its engine: ${refused}`)
  return true
}
