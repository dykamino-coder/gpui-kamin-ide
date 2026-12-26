// The conversation as another engine can be given it natively (continuation.ts
// drivers write it into their own session format).
//
// Every engine calls the same Bridge gateway; only the MCP prefix differs
// (engines.ts), so a gateway call and its full result stay a tool call under
// the target's prefix, and a call the target itself made (an earlier session
// of it) keeps its own name. What the target cannot take natively stays only
// in the unified log: provider signatures, private reasoning and side chains.
// Reasoning is never manufactured into assistant text. A call to a tool the
// target lacks is told as assistant text, call and result. A call whose result
// the items do not hold (a turn cut by the switch) is preserved as attributed interrupted-call text,
// as are its full arguments. Only authenticated Bridge context is left out.
// Images stay image blocks; each driver writes them in its own form.

import { createHash } from 'node:crypto'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { ContentBlock, JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { lineEngine } from '@kamin/bridge-contracts/engine-accounting'
import { gatewayToolFor } from '../engine/engines'
import { withoutContextBlocks } from '../engine/context-block'
import { compactionSummary, formatCompaction, isCompactBoundary, withoutSummary } from './compaction-notice'
import { isTurnEntry } from './turn-entries'
import { formatSwitchNotice, isSwitchEntry, updateTrackedAgent, type AgentIdentity } from './switch-record'
import type { LogItem } from './log-read'

export interface PortableTurn {
  /** The log entry the turn comes from (its timestamp); none for the digest
   *  of the earlier part. */
  entry: JsonlEntry | null
  /** Unique within one delivery and the same every time the same items are
   *  given: the entry's uuid for its first turn, `<uuid>#k` for the k-th
   *  further one, `earlier:<content hash>` for the digest. A driver derives its
   *  records' ids from it, so a repeated write finds what it wrote before. */
  key: string
  role: 'user' | 'assistant'
  /** True for synthetic Bridge system/switch/boundary notes (not real user prompts). */
  meta?: boolean
  /** Text, or blocks: text, image, tool_use (target-named), tool_result. */
  content: string | ContentBlock[]
}

export interface PortableOptions {
  /** Maps a tool call id to one the target's format takes. */
  callId?: (id: string) => string
  /** Digest of the older part of the conversation (ContinuationContext.earlier),
   *  given first as a user turn. */
  earlier?: string
}

/** Plain text of message content (a tool result's included). */
export function contentText(content: string | ContentBlock[]): string {
  if (typeof content === 'string') return content
  return content
    .map((b) => (b.type === 'text' ? b.text : b.type === 'tool_result' ? contentText(b.content) : `[${b.type}]`))
    .join('\n')
}

/** The items' turns for `target`. */
export function portableTurns(
  items: readonly LogItem[],
  target: AgentEngineId,
  options: PortableOptions = {},
): PortableTurn[] {
  const callId = options.callId ?? ((id: string) => id)
  const results = new Set<string>()
  const prompts = new Set<string>()
  for (const { entry } of items) {
    if (!isTurnEntry(entry)) continue
    if (entry.type === 'user' && !entry.attachment) prompts.add(entry.uuid)
    if (Array.isArray(entry.message?.content))
      for (const b of entry.message.content) if (b.type === 'tool_result') results.add(b.tool_use_id)
  }
  const answered = new Set<string>()
  const asText = new Map<string, string>()
  const out: PortableTurn[] = []
  if (options.earlier) {
    const first = items.find((i) => isTurnEntry(i.entry))?.entry ?? null
    const digest = createHash('sha256').update(options.earlier).digest('hex')
    out.push({ entry: first, key: `earlier:${digest}`, role: 'user', meta: true, content: options.earlier })
  }
  let tracked: AgentIdentity | null = null
  for (const [at, { entry }] of items.entries()) {
    if (isSwitchEntry(entry)) {
      const text = formatSwitchNotice(entry, tracked)
      out.push({ entry, key: entry.uuid, role: 'user', meta: true, content: text })
      tracked = updateTrackedAgent(tracked, entry)
      continue
    }
    if (compactionSummary(entry) || (isCompactBoundary(entry) && withoutSummary(items, at))) {
      out.push({ entry, key: entry.uuid, role: 'user', meta: true, content: formatCompaction(entry, tracked) })
      continue
    }
    if (!isTurnEntry(entry) || entry.isMeta || entry.isCompactSummary) continue
    // Said to a turn that was stopped, then given again as a prompt of its own.
    if (prompts.has(String(entry.attachment?.source_uuid))) continue
    const content = entry.message?.content
    if (content === undefined) continue
    let k = 0
    const push = (role: 'user' | 'assistant', c: string | ContentBlock[]) => {
      out.push({ entry, key: k === 0 ? entry.uuid : `${entry.uuid}#${k}`, role, content: c })
      k++
    }
    const role = entry.type as 'user' | 'assistant'
    tracked = updateTrackedAgent(tracked, entry)
    if (typeof content === 'string') {
      const own = withoutContextBlocks(content)
      if (own) push(role, role === 'assistant' ? [{ type: 'text', text: own }] : own)
      continue
    }
    const ownEngine = lineEngine(entry) === target
    const blocks: ContentBlock[] = []
    for (const b of content) {
      if (b.type === 'text') {
        const own = withoutContextBlocks(b.text)
        if (own) blocks.push({ type: 'text', text: own })
      } else if (b.type === 'tool_use' && (!b.id || !results.has(b.id))) {
        blocks.push({
          type: 'text',
          text: `[tool ${b.name} interrupted; result unavailable] ${JSON.stringify(b.input ?? {})}`,
        })
      } else if (b.type === 'tool_use' && b.id) {
        const name = ownEngine ? b.name : gatewayToolFor(b.name, target)
        if (name) {
          answered.add(b.id)
          blocks.push({ type: 'tool_use', id: callId(b.id), name, input: b.input ?? {} })
        } else {
          asText.set(b.id, b.name)
          blocks.push({ type: 'text', text: `[tool ${b.name}] ${JSON.stringify(b.input ?? {})}` })
        }
      } else if (b.type === 'tool_result') {
        if (answered.has(b.tool_use_id)) blocks.push({ ...b, tool_use_id: callId(b.tool_use_id) })
        else {
          push('assistant', [
            {
              type: 'text',
              text: `[${asText.get(b.tool_use_id) ?? b.tool_use_id} result${b.is_error ? ' ERROR' : ''}] ${contentText(typeof b.content === 'string' ? b.content : b.content.filter((part) => part.type !== 'image' && part.type !== 'attachment'))}`,
            },
          ])
          if (Array.isArray(b.content)) {
            const media = b.content.filter((part) => part.type === 'image' || part.type === 'attachment')
            if (media.length) push('user', media)
          }
        }
      } else if (b.type === 'image' || b.type === 'attachment') {
        blocks.push(b)
      }
      // Structured thinking stays in the source journal and unified log.
    }
    if (blocks.length === 0) continue
    // A tool result is the user side of the exchange; the rest keeps its role.
    const turnRole = blocks.some((b) => b.type === 'tool_result') ? 'user' : role
    push(turnRole, turnRole === 'user' && blocks.every((b) => b.type === 'text') ? contentText(blocks) : blocks)
  }
  return out
}
