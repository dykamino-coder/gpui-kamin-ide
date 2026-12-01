// The conversation as another engine can be given it natively (continuation.ts
// drivers write it into their own session format).
//
// Every engine calls the same Bridge gateway; only the MCP prefix differs
// (engines.ts), so a gateway call and its full result stay a tool call under
// the target's prefix. What the target cannot take natively stays only in the
// unified log: another engine's reasoning (signed or encrypted for its own
// provider) and side chains. A call to a tool the target lacks is told as
// assistant text, call and result. A call whose result the items do not hold
// (a turn cut by the switch) is left out, as are Bridge's hidden context blocks.

import type { AgentEngineId } from '../../shared/agent-events'
import type { ContentBlock, JsonlEntry } from '../../shared/jsonl-types'
import { gatewayToolFor } from '../engine/engines'
import { withoutContextBlocks } from '../engine/handoff'
import { isTurnEntry } from './continuation'
import type { LogItem } from './unified-log'

export interface PortableTurn {
  /** The log entry the turn comes from (its uuid and timestamp). */
  entry: JsonlEntry
  role: 'user' | 'assistant'
  /** Text, or blocks: text, tool_use (target-named), tool_result. */
  content: string | ContentBlock[]
}

/** Plain text of message content (a tool result's included). */
export function contentText(content: string | ContentBlock[]): string {
  if (typeof content === 'string') return content
  return content
    .map((b) => (b.type === 'text' ? b.text : b.type === 'tool_result' ? contentText(b.content) : `[${b.type}]`))
    .join('\n')
}

/** The items' turns for `target`; `callId` maps a tool call id to one the
 *  target's format takes. */
export function portableTurns(
  items: readonly LogItem[],
  target: AgentEngineId,
  callId: (id: string) => string = (id) => id,
): PortableTurn[] {
  const results = new Set<string>()
  for (const { entry } of items)
    if (isTurnEntry(entry) && Array.isArray(entry.message?.content))
      for (const b of entry.message.content) if (b.type === 'tool_result') results.add(b.tool_use_id)
  const answered = new Set<string>()
  const asText = new Map<string, string>()
  const out: PortableTurn[] = []
  for (const { entry } of items) {
    if (!isTurnEntry(entry) || entry.isMeta) continue
    const content = entry.message?.content
    if (content === undefined) continue
    const role = entry.type as 'user' | 'assistant'
    if (typeof content === 'string') {
      const own = withoutContextBlocks(content).trim()
      if (own) out.push({ entry, role, content: role === 'assistant' ? [{ type: 'text', text: own }] : own })
      continue
    }
    const blocks: ContentBlock[] = []
    for (const b of content) {
      if (b.type === 'text') {
        const own = withoutContextBlocks(b.text).trim()
        if (own) blocks.push({ type: 'text', text: own })
      } else if (b.type === 'tool_use' && b.id && results.has(b.id)) {
        const name = gatewayToolFor(b.name, target)
        if (name) {
          answered.add(b.id)
          blocks.push({ type: 'tool_use', id: callId(b.id), name, input: b.input ?? {} })
        } else {
          asText.set(b.id, b.name)
          blocks.push({ type: 'text', text: `[tool ${b.name}] ${JSON.stringify(b.input ?? {})}` })
        }
      } else if (b.type === 'tool_result') {
        if (answered.has(b.tool_use_id))
          blocks.push({ type: 'tool_result', tool_use_id: callId(b.tool_use_id), content: b.content })
        else if (asText.has(b.tool_use_id))
          out.push({
            entry,
            role: 'assistant',
            content: [{ type: 'text', text: `[${asText.get(b.tool_use_id)} result] ${contentText(b.content)}` }],
          })
      }
      // Another engine's thinking is not the target's own reasoning.
    }
    if (blocks.length === 0) continue
    // A tool result is the user side of the exchange; the rest keeps its role.
    const turnRole = blocks.some((b) => b.type === 'tool_result') ? 'user' : role
    out.push({
      entry,
      role: turnRole,
      content: turnRole === 'user' && blocks.every((b) => b.type === 'text') ? contentText(blocks) : blocks,
    })
  }
  return out
}
