import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'

interface Turn {
  requests: Set<string>
  rows: Set<string>
  pending: (string | undefined)[]
  waitingForRow: boolean
}

// Codex gives the RPC and the user item different IDs. Both streams are
// ordered within a turn, but item/completed can precede the RPC response.
// Retain only IDs. A failed write consumes its slot without confirming it.
export class CodexSubmissionRows {
  private readonly turns = new Map<string, Turn>()

  /** codex accepted the request and its row has not come. */
  waiting(id: string): boolean {
    for (const turn of this.turns.values()) if (turn.waitingForRow && turn.pending.includes(id)) return true
    return false
  }

  observe(event: AgentEvent, written: boolean): { id: string; uuid: string } | undefined {
    if (event.kind !== 'turn.requestAccepted' && event.kind !== 'message.user') return
    if (!event.threadId || !event.turnId) return
    const key = JSON.stringify([event.threadId, event.turnId])
    const request = event.kind === 'turn.requestAccepted'
    const value = request ? event.clientUserMessageId : event.id
    let turn = this.turns.get(key)
    if (!turn) {
      if (this.turns.size >= 32) this.turns.delete(this.turns.keys().next().value!)
      turn = { requests: new Set(), rows: new Set(), pending: [], waitingForRow: request }
      this.turns.set(key, turn)
    }
    const seen = request ? turn.requests : turn.rows
    if (value && seen.has(value)) return
    if (turn.requests.size + turn.rows.size >= 512 || turn.pending.length >= 256) return
    if (value) seen.add(value)
    const current = written ? value : undefined
    if (!turn.pending.length || turn.waitingForRow === request) {
      turn.waitingForRow = request
      turn.pending.push(current)
      return
    }
    const previous = turn.pending.shift()
    if (!previous || !current) return
    return request ? { id: current, uuid: previous } : { id: previous, uuid: current }
  }
}
