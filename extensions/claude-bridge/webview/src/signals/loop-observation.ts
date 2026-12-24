import { computed } from '@preact/signals'
import { tabs } from './tabs'
import { jsonlEntriesByTab, getJsonlStructureVersion } from './jsonl'
import { analyzeTurns, type TurnAnalysis } from '../utils/loop-observation'

const cache = new Map<string, { key: string; analysis: TurnAnalysis }>()
let previousKey = ''
let previous = new Map<string, TurnAnalysis>()

export const loopObservations = computed(() => {
  const openTabs = tabs.value
  const entries = jsonlEntriesByTab.value
  const stateKey = JSON.stringify(
    openTabs.map((t) => [
      t.id,
      t.sessionId,
      t.conversationId,
      t.connectionAuthority,
      t.cwd,
      getJsonlStructureVersion(t.id),
    ]),
  )
  if (stateKey === previousKey) return previous
  const analyses = new Map<string, TurnAnalysis>()
  const liveIds = new Set(openTabs.map((t) => t.id))
  for (const id of cache.keys()) if (!liveIds.has(id)) cache.delete(id)
  for (const tab of openTabs) {
    const key = JSON.stringify([tab.sessionId, tab.conversationId, getJsonlStructureVersion(tab.id)])
    let cached = cache.get(tab.id)
    if (cached?.key !== key) {
      cached = { key, analysis: analyzeTurns(entries.get(tab.id) ?? []) }
      cache.set(tab.id, cached)
    }
    analyses.set(tab.id, cached.analysis)
  }
  previousKey = stateKey
  previous = analyses
  return previous
})
