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
  /** How the chat followed its end since the page loaded. */
  scroll?: ScrollCounters
}

/** Counts only, for the follow-the-end budget of the pinned chat. */
export interface ScrollCounters {
  /** Moves to a new end, and how many of them were eased. */
  steps: number
  easedSteps: number
  /** Frames on which the panel was scrolled: each repaints it whole. */
  writes: number
  /** Moves up that the reader did not make while the view was pinned. */
  upJumps: number
  /** Longest time the end was more than 80 px away before the panel moved. */
  maxLagMs: number
}

export interface AgentRetentionCounters {
  slots: number
  storedEntries: number
  uuidIndex: number
  closedTabSlots: number
}
