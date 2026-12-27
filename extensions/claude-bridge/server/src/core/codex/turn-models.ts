import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'

// A settings change selects the next request. Late usage and buffered
// assistant rows belong to the turn that produced them.
export class TurnModels {
  next: string | undefined
  private readonly recent = new Map<string, string | undefined>()

  observe(event: AgentEvent) {
    if (event.kind === 'session.started') {
      this.next = event.model ?? undefined
      this.recent.clear()
    }
    if (!('turnId' in event) || !event.turnId) return
    const id = event.turnId
    if (event.kind === 'model.rerouted') this.recent.set(id, event.to)
    else if (!this.recent.has(id)) this.recent.set(id, this.next)
    if (this.recent.size > 256) this.recent.delete(this.recent.keys().next().value!)
  }

  of(event: AgentEvent) {
    return 'turnId' in event && event.turnId && this.recent.has(event.turnId)
      ? this.recent.get(event.turnId)
      : this.next
  }
}
