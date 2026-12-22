import { isAssistantNotice } from '@kamin/bridge-contracts/conversation-records'
import { ConversationMessageCounter } from '@kamin/bridge-contracts/conversation-messages'
import type { ConversationStatistics, CostEntry } from '@kamin/bridge-contracts/conversation-cost'
import { isEngineUsageLine, isUsagelessItemLine, lineEngine } from '@kamin/bridge-contracts/engine-accounting'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'

/** Consume the same ordered records as the cost publisher. Do not retain bodies
 * or tool inputs. A full replay creates a new fold, never another page delta. */
export class ConversationStatisticsFold {
  private messages = new ConversationMessageCounter()
  private users = 0
  private answers = 0
  private compactions = 0
  private calls = 0
  private readonly tools = new Set<string>()
  private readonly compactIds = new Set<string>()
  private readonly engines = new Set<string>()
  private readonly usage = new Map<string, number>()
  private tokens: number | null = null

  accept(entry: CostEntry): void {
    const row = entry as JsonlEntry
    if (row.isSidechain) return
    if (entry.type === 'system' && entry.subtype === 'compact_boundary') {
      if (entry.uuid && this.compactIds.has(entry.uuid)) return
      if (entry.uuid) this.compactIds.add(entry.uuid)
      this.compactions++
      return
    }
    const engineUsage = isEngineUsageLine(entry)
    if (entry.type !== 'assistant' && !engineUsage) {
      if (entry.type === 'user' || entry.type === 'attachment') this.users += this.messages.add(row)
      return
    }
    const engine = lineEngine(entry)
    if (isAssistantNotice(row)) return
    this.engines.add(engine)
    if (row.type === 'assistant') {
      this.answers += this.messages.add(row)
      const content = row.message?.content
      if (Array.isArray(content))
        for (const [index, block] of content.entries()) {
          if (block?.type !== 'tool_use') continue
          const call = block.id || (entry.uuid && entry.uuid + ':' + index)
          const id = call && engine + ':' + call
          if (id && this.tools.has(id)) continue
          if (id) this.tools.add(id)
          this.calls++
        }
    }
    // Codex and Antigravity have one usage record per response. Claude may
    // repeat or refine a single message's cumulative usage over several rows.
    const u = engineUsage ? entry.usage : isUsagelessItemLine(entry) ? undefined : entry.message?.usage
    if (!u) return
    const parts = [u.input_tokens, u.cache_read_input_tokens, u.cache_creation_input_tokens, u.output_tokens]
    const values = parts.filter((n): n is number => n !== undefined)
    if (!values.length || !values.every((n) => Number.isSafeInteger(n) && n >= 0)) return
    const sum = values.reduce((a, b) => a + b, 0)
    const id = engineUsage ? entry.uuid : entry.message?.id || entry.uuid
    const key = id && engine + ':' + id
    const previous = key ? (this.usage.get(key) ?? 0) : 0
    if (key) this.usage.set(key, Math.max(previous, sum))
    this.tokens = (this.tokens ?? 0) + Math.max(0, sum - previous)
  }

  checkpoint() {
    return {
      totals: this.snapshot(),
      messages: this.messages.checkpoint(),
      tools: [...this.tools],
      compactIds: [...this.compactIds],
      usage: [...this.usage],
    }
  }

  static resume(saved: ReturnType<ConversationStatisticsFold['checkpoint']>) {
    const fold = new ConversationStatisticsFold()
    fold.messages = ConversationMessageCounter.resume(saved.messages)
    fold.users = saved.totals.userMessages
    fold.answers = saved.totals.assistantMessages
    fold.calls = saved.totals.toolCalls
    fold.compactions = saved.totals.compactions
    fold.tokens = saved.totals.tokens
    for (const id of saved.tools) fold.tools.add(id)
    for (const id of saved.compactIds) fold.compactIds.add(id)
    for (const engine of saved.totals.engines) fold.engines.add(engine)
    for (const [key, value] of saved.usage) fold.usage.set(key, value)
    return fold
  }

  snapshot(): ConversationStatistics {
    return {
      userMessages: this.users,
      assistantMessages: this.answers,
      toolCalls: this.calls,
      compactions: this.compactions,
      tokens: this.tokens,
      engines: [...this.engines],
    }
  }
}
