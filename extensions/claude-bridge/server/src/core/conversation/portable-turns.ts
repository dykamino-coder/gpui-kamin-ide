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
import type { AgentEngineId } from '../../shared/agent-events'
import type { ContentBlock, JsonlEntry } from '../../shared/jsonl-types'
import { lineEngine } from '../../shared/engine-accounting'
import { engineDisplayName, gatewayToolFor, isAgentEngineId } from '../engine/engines'
import { withoutContextBlocks } from '../engine/handoff'
import { isTurnEntry } from './continuation'
import { ENGINE_SWITCH_SUBTYPE, type LogItem } from './unified-log'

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
  /** True for synthetic Bridge transition/boundary notes (not real user prompts). */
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

function formatIdentity(engine: unknown, model: unknown): string {
  const name =
    typeof engine === 'string' && isAgentEngineId(engine) ? engineDisplayName(engine) : String(engine || 'Unknown')
  const clean = typeof model === 'string' && model.trim() && model.trim() !== '<synthetic>' ? model.trim() : null
  return clean ? `${name} (${clean})` : name
}

function formatSwitchTransition(entry: JsonlEntry, prev: { engine: string; model: string | null } | null): string {
  const raw = entry as JsonlEntry & {
    engine?: unknown
    model?: unknown
    fromEngine?: unknown
    fromModel?: unknown
    content?: unknown
  }
  const from =
    typeof raw.fromEngine === 'string' && isAgentEngineId(raw.fromEngine)
      ? formatIdentity(raw.fromEngine, raw.fromModel)
      : prev
        ? formatIdentity(prev.engine, prev.model)
        : null
  const to =
    typeof raw.engine === 'string' && raw.engine
      ? formatIdentity(raw.engine, raw.model)
      : typeof raw.content === 'string'
        ? raw.content.replace(/^→\s*/, '').trim() || 'Unknown'
        : 'Unknown'
  const when = typeof entry.timestamp === 'string' && entry.timestamp ? ` at ${entry.timestamp}` : ''
  const transition = from ? `from ${from} to ${to}` : `to ${to}`
  return `[Bridge system note: Model switched ${transition}${when}. Earlier assistant messages were written by the previously active engine/model — do not attribute them to yourself.]`
}

/** The items' turns for `target`. */
export function portableTurns(
  items: readonly LogItem[],
  target: AgentEngineId,
  options: PortableOptions = {},
): PortableTurn[] {
  const callId = options.callId ?? ((id: string) => id)
  const results = new Set<string>()
  for (const { entry } of items)
    if (isTurnEntry(entry) && Array.isArray(entry.message?.content))
      for (const b of entry.message.content) if (b.type === 'tool_result') results.add(b.tool_use_id)
  const answered = new Set<string>()
  const asText = new Map<string, string>()
  const out: PortableTurn[] = []
  if (options.earlier) {
    const first = items.find((i) => isTurnEntry(i.entry))?.entry ?? null
    const digest = createHash('sha256').update(options.earlier).digest('hex')
    out.push({ entry: first, key: `earlier:${digest}`, role: 'user', meta: true, content: options.earlier })
  }
  let tracked: { engine: string; model: string | null } | null = null
  for (const { entry } of items) {
    if (entry.type === 'system' && (entry as { subtype?: unknown }).subtype === ENGINE_SWITCH_SUBTYPE) {
      out.push({ entry, key: entry.uuid, role: 'user', meta: true, content: formatSwitchTransition(entry, tracked) })
      const raw = entry as { engine?: unknown; model?: unknown }
      if (typeof raw.engine === 'string' && isAgentEngineId(raw.engine)) {
        tracked = { engine: raw.engine, model: typeof raw.model === 'string' ? raw.model : null }
      }
      continue
    }
    if (!isTurnEntry(entry) || (entry.isMeta && !entry.isCompactSummary)) continue
    if (entry.type === 'assistant') {
      const eng = lineEngine(entry)
      const mod = typeof entry.message?.model === 'string' ? entry.message.model : null
      if (isAgentEngineId(eng))
        tracked = { engine: eng, model: mod ?? (tracked?.engine === eng ? tracked.model : null) }
    }
    const content = entry.message?.content
    if (content === undefined) continue
    let k = 0
    const push = (role: 'user' | 'assistant', c: string | ContentBlock[]) => {
      out.push({ entry, key: k === 0 ? entry.uuid : `${entry.uuid}#${k}`, role, content: c })
      k++
    }
    const role = entry.type as 'user' | 'assistant'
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
