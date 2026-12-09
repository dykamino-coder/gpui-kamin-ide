// ============================================================================
// EventBus - Real-time event system for dashboard updates
// ============================================================================

import { warnLog } from '../logging'

export type BridgeEventType =
  | 'health:updated'
  | 'account:updated'
  | 'codex:account-updated'
  | 'claude:account-updated'
  | 'terminal:sessions'
  | 'usage:updated'
  | 'session:created'
  | 'session:destroyed'
  | 'session:updated'
  | 'session:tree-updated'
  | 'session:reaped'
  | 'mcp:call'
  | 'request:start'
  | 'request:complete'
  | 'request:error'
  | 'elicitation:pending'
  | 'elicitation:resolved'

export interface BridgeEvent {
  type: BridgeEventType
  data: unknown
  timestamp: number
}

class EventBus {
  private listeners = new Map<string, Set<(event: BridgeEvent) => void>>()
  private broadcastFn: ((event: BridgeEvent) => void) | null = null

  /**
   * Emit an event to all matching listeners and the broadcast function.
   * A failing listener never stops the others; its failure is reported with
   * the event type, so a stale consumer is not mistaken for "no change".
   */
  emit(type: BridgeEventType, data: unknown): void {
    const event: BridgeEvent = { type, data, timestamp: Date.now() }
    for (const key of [type, '*']) {
      for (const handler of this.listeners.get(key) ?? []) {
        try {
          handler(event)
        } catch (error) {
          warnLog('event bus: listener failed', { type, error: String(error) })
        }
      }
    }
    // Forward to broadcast function (set by WebSocket server)
    if (this.broadcastFn) {
      try {
        this.broadcastFn(event)
      } catch (error) {
        warnLog('event bus: broadcast failed', { type, error: String(error) })
      }
    }
  }
  /**
   * Subscribe to events of a specific type, or '*' for all events.
   * Returns an unsubscribe function.
   */
  on(type: BridgeEventType | '*', handler: (event: BridgeEvent) => void): () => void {
    if (!this.listeners.has(type)) {
      this.listeners.set(type, new Set())
    }

    const handlers = this.listeners.get(type)!
    handlers.add(handler)

    // Return unsubscribe function
    return () => {
      handlers.delete(handler)
      if (handlers.size === 0) {
        this.listeners.delete(type)
      }
    }
  }

  /**
   * Set the broadcast function used by the WebSocket server to forward
   * ALL events to connected clients.
   */
  setBroadcast(fn: (event: BridgeEvent) => void): void {
    this.broadcastFn = fn
  }
}

export const eventBus = new EventBus()
