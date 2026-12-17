// Deleting a conversation's server data: one request per conversation, settled
// by the server's `session:delete-result`. A server without the reply, or none
// within the limit, is reported as unknown, never as success.

import type { DeletionResult } from '../session/conversation-delete.js'
export type { DeletionResult }

export const DELETION_TIMEOUT_MS = 60_000

export class ConversationDeletion {
  private readonly pending = new Map<string, (result: DeletionResult) => void>()

  constructor(
    private readonly port: {
      /** An open socket of a confirmed session. */
      ready(): boolean
      /** Sends `session:delete-data`. */
      request(conversationId: string): void
    },
  ) {}

  delete(conversationId: string, timeoutMs = DELETION_TIMEOUT_MS): Promise<DeletionResult> {
    if (!this.port.ready())
      return Promise.resolve({ ok: false, error: 'Bridge is not connected; the conversation was not deleted.' })
    this.pending.get(conversationId)?.({ ok: false, error: 'A newer deletion of this conversation replaced this one.' })
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.pending.get(conversationId) !== finish) return
        this.pending.delete(conversationId)
        resolve({ ok: false, error: 'The server did not confirm the deletion; check the conversation and try again.' })
      }, timeoutMs)
      const finish = (result: DeletionResult) => {
        clearTimeout(timer)
        resolve(result)
      }
      this.pending.set(conversationId, finish)
      this.port.request(conversationId)
    })
  }

  /** `session:delete-result`. */
  settle(conversationId: string, ok: boolean, error?: string): void {
    const settle = this.pending.get(conversationId)
    this.pending.delete(conversationId)
    settle?.(ok ? { ok } : { ok, error: error ?? 'The server could not delete this conversation.' })
  }
}
