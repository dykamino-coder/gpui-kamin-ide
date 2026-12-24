// What a Bridge page reports of its own memory for the incident log (diag:renderer-sample).
export type IncidentSampleRole = 'chat' | 'tools' | 'customize'

export interface RendererIncidentSample {
  role: IncidentSampleRole
  heapMB?: number
  retainedTabs: number
  retainedEntries: number
  activeEntries: number
  storeWindow: number
  scrollUpMax: number
  windowState: 'within-configured-window' | 'over-configured-window'
  /** Subagent transcript retention (INC-2026-0008). Always counted here; the
   *  extension host forwards it to the incident log only when the debug
   *  acceptance switch KAMIN_DEBUG_AGENT_RETENTION=1 is set. Counts only. */
  agentRetention?: AgentRetentionCounters
}

export interface AgentRetentionCounters {
  slots: number
  storedEntries: number
  uuidIndex: number
  closedTabSlots: number
}
