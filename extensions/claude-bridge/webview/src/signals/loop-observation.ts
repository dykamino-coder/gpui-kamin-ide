import { tabs } from './tabs'
import { getJsonlEntries, getJsonlStructureVersion } from './jsonl'
import { analyzeTurns, type TurnAnalysis } from '../utils/loop-observation'

const cache = new Map<string, { version: number; analysis: TurnAnalysis }>()

/** What the turns of one chat repeat. Streamed text changes no answer here. */
export function loopObservation(tabId: string): TurnAnalysis {
  const rows = getJsonlEntries(tabId)
  const version = getJsonlStructureVersion(tabId)
  const known = cache.get(tabId)
  if (known?.version === version) return known.analysis
  const analysis = analyzeTurns(rows)
  if (!known) for (const id of cache.keys()) if (!tabs.peek().some((tab) => tab.id === id)) cache.delete(id)
  cache.set(tabId, { version, analysis })
  return analysis
}
