import type { JSX } from 'preact'
import { type ToolResultMap, isApiErrorEntry } from '@kamin/bridge-client/chat-view'
import type { JsonlEntryData } from '../../types/jsonl'
import { gapOf } from '../../signals/history-gaps'
import { HistoryGapRow } from './HistoryGapRow'
import { liveContent } from './live-turn'
import { isSettledProse, PreparedJsonlRow, prepareJsonlRow } from './JsonlEntry'
import { selectDrawableWindow } from './render-window'
import { RunKeys } from './run-keys'

export class ChatRowCache extends Map<string, {
  entry: JsonlEntryData
  draw: ReturnType<typeof prepareJsonlRow>
  ver: string | null
}> {
  readonly runs = new RunKeys()
}

/** Cache only rows visited by this window. Older page fusion can replace a row without changing its UUID. */
export function prepareChatWindow(
  cache: ChatRowCache,
  displayedEntries: readonly JsonlEntryData[],
  viewport: { limit: number; end?: number },
  ver: string,
  toolResults: ToolResultMap | undefined,
  working: boolean,
) {
  const total = displayedEntries.length
  // Only immutable prose is safe to reuse near the streaming hand-off.
  const LIVE_TAIL_UNCACHED = 12
  const liveCutoff = total - LIVE_TAIL_UNCACHED
  const usedCacheKeys = new Set<string>()

  const renderRow = (e: JsonlEntryData, i: number): JSX.Element | null => {
    const gap = gapOf(e)
    if (gap) return <HistoryGapRow gap={gap} />
    // Collapse consecutive system/api_error retries — only the last is
    // interesting (latest attempt + most recent timestamp). Earlier
    // ones are pure noise during rate-limit back-off storms.
    if (isApiErrorEntry(e) && i + 1 < total && isApiErrorEntry(displayedEntries[i + 1]!)) return null
    const cacheKey = e.uuid ?? e.message?.id
    const prose = isSettledProse(e)
    // A renewed stream retains its unchanged prose parts by identity.
    // Still invalidate on a new entry or revision, including the handoff.
    const content = e.message?.content
    const liveProse = e.__streaming && e.type === 'assistant' && Array.isArray(content) &&
      content.length === 1 && content[0]?.type === 'text' && e.__streamingActiveBlock === undefined
    const cacheable = liveProse || prose || (i < liveCutoff && !e.__streaming)
    let draw: ReturnType<typeof prepareJsonlRow>
    if (cacheable && cacheKey != null) {
      usedCacheKeys.add(cacheKey)
      let row = cache.get(cacheKey)
      const revision = prose ? null : ver
      if (!row || row.entry !== e || row.ver !== revision) {
        // Avoid retaining a previous tab-wide results map in a long-lived text row.
        row = { entry: e, draw: prepareJsonlRow({ entry: e, toolResults: prose ? undefined : toolResults }), ver: revision }
        cache.set(cacheKey, row)
      }
      draw = row.draw
    } else {
      const entry = working ? liveContent(e) : e
      draw = entry && prepareJsonlRow({ entry, toolResults })
    }
    return draw ? <PreparedJsonlRow draw={draw} /> : null
  }
  const win = selectDrawableWindow(displayedEntries, viewport.limit, renderRow, viewport.end)
  if (cache.size > usedCacheKeys.size) {
    for (const k of cache.keys()) if (!usedCacheKeys.has(k)) cache.delete(k)
  }
  return win
}
