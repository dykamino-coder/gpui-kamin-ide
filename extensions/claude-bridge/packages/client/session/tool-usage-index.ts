import { lineEngine } from './line-engine.js'
import { stripMcpPrefix } from './mcp-tool-name.js'
import { isAssistantNotice } from './conversation-records.js'
import type { JsonlEntry } from './transcript-model.js'

export interface ToolUsage {
  name: string
  count: number
  failed: number
  lastTs: string
}

// The file cursor excludes replayed ranges. Only overlapping message parts,
// recent repeated ids and results arriving separately need individual state.
export const TOOL_USAGE_SEEN_MAX = 20_000
interface Seen { name?: string; failed?: boolean }

export class ToolUsageIndex {
  private readonly counts = new Map<string, ToolUsage>()
  private readonly seen = new Map<string, Seen>()
  private readonly oldest = this.seen.keys()
  total = 0

  get retained(): number { return this.seen.size }

  private remember(key: string): Seen {
    const found = this.seen.get(key)
    if (found) return found
    const call = {}
    this.seen.set(key, call)
    if (this.seen.size > TOOL_USAGE_SEEN_MAX) {
      const first = this.oldest.next()
      if (!first.done) this.seen.delete(first.value)
    }
    return call
  }

  add(row: JsonlEntry): boolean {
    const blocks = row.message?.content
    if (!Array.isArray(blocks) || row.isSidechain || isAssistantNotice(row)) return false
    const engine = lineEngine(row)
    let changed = false
    for (const [at, block] of blocks.entries()) {
      if (row.type === 'user' && block?.type === 'tool_result' && block.is_error === true && block.tool_use_id) {
        const call = this.remember(engine + ':' + block.tool_use_id)
        if (call.failed) continue
        call.failed = true
        if (call.name !== undefined) {
          this.counts.get(call.name)!.failed++
          changed = true
        }
      }
      if (row.type !== 'assistant' || block?.type !== 'tool_use' || typeof block.name !== 'string') continue
      const key = block.id || (row.uuid && row.uuid + ':' + at)
      const call: Seen = key ? this.remember(engine + ':' + key) : {}
      if (call.name !== undefined) continue
      const name = stripMcpPrefix(block.name)
      call.name = name
      const current = this.counts.get(name) ?? { name, count: 0, failed: 0, lastTs: '' }
      current.count++
      if (call.failed) current.failed++
      if (row.timestamp && row.timestamp > current.lastTs) current.lastTs = row.timestamp
      this.counts.set(name, current)
      this.total++
      changed = true
    }
    return changed
  }

  snapshot(): ToolUsage[] {
    return Array.from(this.counts.values(), tool => ({ ...tool }))
  }

  checkpoint() {
    return { counts: this.snapshot(), seen: Array.from(this.seen, ([id, call]) => [id, { ...call }] as const) }
  }

  static resume(saved: ReturnType<ToolUsageIndex['checkpoint']>): ToolUsageIndex {
    const index = new ToolUsageIndex()
    for (const tool of saved.counts) {
      index.counts.set(tool.name, { ...tool })
      index.total += tool.count
    }
    for (const [id, call] of saved.seen) index.seen.set(id, { ...call })
    return index
  }
}
