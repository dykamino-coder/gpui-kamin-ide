import type { CompletedTurn, TurnObservation } from './turn-analysis'
export { analyzeTurns, TurnAnalyzer } from './turn-analysis'
export type { CompletedTurn, TurnObservation, TurnAnalysis } from './turn-analysis'

export interface TurnBaseline {
  durationMs: number
  toolCalls: number
  samples: number
}
export class ProjectTurnHistory {
  private projects = new Map<string, Map<string, CompletedTurn>>()

  observe(project: string, conversation: string, turns: readonly CompletedTurn[]): TurnBaseline | null {
    const history = this.projects.get(project) ?? new Map<string, CompletedTurn>()
    for (const turn of turns) history.set(`${conversation}:${turn.key}`, turn)
    const recent = [...history.entries()].sort((a, b) => b[1].endedAt - a[1].endedAt).slice(0, 40)
    this.projects.delete(project)
    this.projects.set(project, new Map(recent))
    if (this.projects.size > 32) this.projects.delete(this.projects.keys().next().value!)
    if (recent.length < 5) return null
    const median = (values: number[]) => {
      values.sort((a, b) => a - b)
      const mid = values.length >> 1
      return values.length % 2 ? values[mid]! : (values[mid - 1]! + values[mid]!) / 2
    }
    return {
      durationMs: median(recent.map(([, t]) => t.durationMs)),
      toolCalls: median(recent.map(([, t]) => t.toolCalls)),
      samples: recent.length,
    }
  }
}

export type LoopSignal = 'repeated-calls' | 'repeated-errors' | 'long-turn' | 'many-calls'
export function loopSignal(
  current: TurnObservation | null,
  baseline: TurnBaseline | null,
  now: number,
  liveWorking: boolean,
): LoopSignal | null {
  if (!liveWorking || !current || now < current.startedAt) return null
  if (current.repeatedErrors >= 3) return 'repeated-errors'
  if (current.repeatedCalls >= 4) return 'repeated-calls'
  if (!baseline || baseline.samples < 5) return null
  if (baseline.toolCalls > 0 && current.toolCalls > 2.5 * baseline.toolCalls) return 'many-calls'
  if (now - current.startedAt > 2.5 * baseline.durationMs) return 'long-turn'
  return null
}
