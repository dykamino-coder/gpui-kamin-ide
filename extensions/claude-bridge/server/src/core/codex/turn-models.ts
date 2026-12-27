import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'

// Keep provider overrides separately so normal starts cannot evict a reroute.
export class TurnModels {
  next: string | undefined
  private readonly recent = new Map<string, string | undefined>()
  private readonly rerouted = new Map<string, string>()
  private evicted = false

  observe(event: AgentEvent) {
    if (event.kind === 'session.started') {
      this.next = event.model ?? undefined
      this.recent.clear()
      this.rerouted.clear()
      this.evicted = false
    }
    if (!('turnId' in event) || !event.turnId) return
    const id = event.turnId
    if (event.kind === 'model.rerouted') {
      this.recent.delete(id)
      this.rerouted.set(id, event.to)
      this.trim(this.rerouted)
      return
    }
    if (this.rerouted.has(id)) return
    const started = event.kind === 'turn.started' || event.kind === 'turn.requestAccepted'
    if (started && event.requestedModel !== undefined) {
      this.recent.set(id, event.requestedModel ?? undefined)
    } else if (!this.recent.has(id)) {
      // Support resumed streams without a start. After eviction, an unknown
      // late row cannot be distinguished from a new turn without a start.
      if (this.evicted && event.kind !== 'turn.started') return
      this.recent.set(id, this.next)
    }
    this.trim(this.recent)
  }

  private trim(map: Map<string, string | undefined>) {
    if (map.size <= 256) return
    this.evicted = true
    map.delete(map.keys().next().value!)
  }

  of(event: AgentEvent) {
    if (!('turnId' in event) || !event.turnId) return this.next
    return this.rerouted.get(event.turnId) ?? this.recent.get(event.turnId)
  }
}
