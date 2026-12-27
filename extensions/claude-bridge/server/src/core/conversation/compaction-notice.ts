// What another engine is told where one engine compacted its context: who did
// it, when, and the summary it wrote. The original messages stay in the log and
// are given beside it.

import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { withoutContextBlocks } from '../engine/context-block'
import { engineDescriptor } from '../engine/engines'
import type { HandoffSource } from '../engine/handoff-source'
import { resolveAssistantAuthor, type AgentIdentity } from './switch-record'
import { isTurnEntry } from './turn-entries'

export interface CompactionPlace {
  who: string
  at: string | null
  index: number
}

export const isCompactBoundary = (entry: JsonlEntry): boolean =>
  entry.type === 'system' && (entry as { subtype?: string }).subtype === 'compact_boundary'

/** The summary an engine wrote when it compacted; '' for any other entry. */
export function compactionSummary(entry: JsonlEntry): string {
  if (!entry.isCompactSummary) return ''
  const content = entry.message?.content ?? ''
  const text =
    typeof content === 'string' ? content : content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n')
  return withoutContextBlocks(text).trim()
}

/** Whether the compaction that begins at `entries[at]` left no summary: the
 *  engine keeps it to itself, or was stopped before it wrote one. */
export function withoutSummary(entries: readonly { entry: JsonlEntry }[], at: number): boolean {
  for (let i = at + 1; i < entries.length; i++) {
    const { entry } = entries[i]!
    if (compactionSummary(entry)) return false
    if (isTurnEntry(entry) || isCompactBoundary(entry)) return true
  }
  return true
}

export function formatCompaction(entry: JsonlEntry, tracked: AgentIdentity | null): string {
  const summary = compactionSummary(entry)
  const who = resolveAssistantAuthor(entry, tracked).label
  const when = entry.timestamp ? ` at ${entry.timestamp}` : ''
  const note = `Bridge system note: ${who} compacted its context here${when}.`
  return summary
    ? `[${note} Its summary of the conversation before this point:]\n${summary}`
    : `[${note} Its summary is not available to you; the original messages before this point stay in the conversation.]`
}

/** Compactions since the last summary that can be read, for the part of a
 *  conversation that is not given: what they held is known to nobody but the
 *  engine that made them. */
export class HiddenCompactions {
  private places: CompactionPlace[]

  constructor(places: readonly CompactionPlace[] = []) {
    this.places = places.slice()
  }

  /** `index`: the place of the entry in the caller's count. */
  read(entry: JsonlEntry, tracked: AgentIdentity | null, index = 0): void {
    // The boundary comes before its summary: a summary accounts for it too.
    if (compactionSummary(entry)) this.places = []
    else if (isCompactBoundary(entry))
      this.places.push({ who: resolveAssistantAuthor(entry, tracked).label, at: entry.timestamp ?? null, index })
  }

  snapshot(): CompactionPlace[] {
    return this.places.slice()
  }

  /** '' when every compaction before `end` left a summary. */
  note(source: HandoffSource, end = Infinity): string {
    const places = this.places.filter((p) => p.index < end)
    if (!places.length) return ''
    const tool = engineDescriptor(source.target ?? source.engine).mcpTool.name
    const runs: Array<{ who: string; times: Array<string | null> }> = []
    for (const { who, at } of places) {
      if (runs.at(-1)?.who === who) runs.at(-1)!.times.push(at)
      else runs.push({ who, times: [at] })
    }
    const said = runs.map(({ who, times }) => {
      const [first, last] = [times[0] ?? 'an unknown time', times.at(-1) ?? 'an unknown time']
      return times.length === 1 ? `${who} at ${first}` : `${who} ${times.length} times from ${first} to ${last}`
    })
    return (
      `[Bridge system note: in the part that is not loaded the context was compacted ${places.length} time(s) and no summary ` +
      `is available to you: ${said.join(', ')}. You do not know what was decided there. ` +
      `Before you continue work begun in that part, restore a short summary of it for yourself: ` +
      `${tool('project_session_outline')} (session_id: "${source.conversationId}") lists these places as compact_segments ` +
      `together with the requests of the user; read the messages around them with ${tool('project_session_read')}.]`
    )
  }
}
