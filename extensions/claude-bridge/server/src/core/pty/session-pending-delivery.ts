import type { WebSocket } from 'ws'
import type { ClientToServerMsg } from '../types/ws'
import { sendActionError } from './session-error'
import { sendToClient } from './session-io'

/** A socket owns each in-flight receipt until dispatch or an explicit refusal. */
export class PendingDelivery {
  readonly held = new Map<string, string>()
  private returned = new Set<string>()
  constructor(private ws: WebSocket) {}

  track(msg: ClientToServerMsg): void {
    if (msg.type === 'session:submitText' && msg.submissionId) this.held.set(msg.submissionId, msg.data)
  }

  reject(msg: ClientToServerMsg, warning: string): void {
    if (msg.type === 'session:submitText' && msg.submissionId) this.refuse(msg.submissionId, msg.data, warning)
    else sendActionError(this.ws, warning)
  }

  returnAll(warning: string): void {
    for (const [id, text] of this.held) this.refuse(id, text, warning)
    this.held.clear()
  }

  finish(msg: ClientToServerMsg): void {
    if (msg.type !== 'session:submitText' || !msg.submissionId) return
    this.held.delete(msg.submissionId)
    this.returned.delete(msg.submissionId)
  }

  private refuse(id: string, text: string, warning: string): void {
    if (this.returned.has(id)) return
    this.returned.add(id)
    this.held.delete(id)
    sendToClient(this.ws, {
      type: 'session:submission',
      id,
      text,
      state: 'cancelled',
      rejected: true,
      cancelable: false,
      warning,
      createdAt: Date.now(),
    })
  }
}
