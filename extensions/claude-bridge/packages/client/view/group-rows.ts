// Stored rows made into the rows a chat shows: the records of one message are
// one, Claude's notes are prose, and calls in a row are one burst.
import { lineEngine } from '../session/line-engine.js'
import { progressNotes } from '../session/progress-notes.js'
import { stripMcpPrefix } from '../session/mcp-tool-name.js'
import type { ChatBlock, ChatRow } from './chat-row.js'
import { assistantBlockDraws } from './entry-draws.js'
import { hasReaderTool } from './reader-tools.js'
import { isToolOnlyAssistantEntry, isToolResultEntry, RENDERABLE_ENTRY_TYPES } from './row-kinds.js'
import { stableBurst, stableCopy, stablePair } from './stable-copies.js'
import { contentWithThinkingDuration } from './thinking-duration.js'

/** A ShowWidget renders as its own clean visual — it must never be folded into a
 *  collapsed tool burst, so an entry carrying one is kept standalone. */
function hasWidgetTool(entry: ChatRow): boolean {
  const content = entry.message?.content
  if (!Array.isArray(content)) return false
  return (content as ChatBlock[]).some(
    (b) => b.type === 'tool_use' && stripMcpPrefix(b.name || '') === 'ShowWidget',
  )
}

/** Claude's notes between tool calls as prose. */
const narrationRow = stableCopy((e): ChatRow => {
  const notes = progressNotes(e)
  if (!notes.length || !Array.isArray(e.message?.content)) return e
  const content = e.message.content.slice()
  for (const { index, text, summary } of notes) content[index] = { type: 'text', text, progressSummary: summary }
  return { ...e, message: { ...e.message, content } }
})

export function surfaceNarrationThinking(entries: ChatRow[]): ChatRow[] {
  let out: ChatRow[] | undefined
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!
    if (e.type !== 'assistant' || e.__streaming !== undefined || lineEngine(e) !== 'claude') continue
    const row = narrationRow(e)
    if (row === e) continue
    out ??= entries.slice()
    out[i] = row
  }
  return out ?? entries
}

/**
 * Split an assistant message that carries BOTH prose and tool_use into the
 * bubble part and the tool part; null when there's nothing to split.
 *
 * The model routinely narrates before it acts ("Now I'll rebuild:" + a Bash in
 * the same message). Such an entry is not tool-ONLY, so it could never start a
 * burst. The ordered row partition handles interleaved prose/tools instead.
 *
 * Keep the original uuid for chain membership. The group has its own render key.
 * Safe to share `message.id` too: this runs on the render copy, never the store.
 */
const splitProseFromTools = stableCopy((e): { prose: ChatRow; tools: ChatRow } | null => {
  if (e.type !== 'assistant') return null
  const content = e.message?.content
  if (!Array.isArray(content)) return null
  const blocks = content as ChatBlock[]
  const hasTool = blocks.some((b) => b.type === 'tool_use')
  if (!hasTool || !blocks.some(b => b.type !== 'tool_use' && assistantBlockDraws(b))) return null
  if (blocks.slice(blocks.findIndex(b => b.type === 'tool_use') + 1)
    .some(b => b.type !== 'tool_use' && assistantBlockDraws(b))) return null
  const clone = (keep: (b: ChatBlock) => boolean): ChatRow =>
    ({ ...e, message: { ...e.message, content: blocks.filter(keep) } }) as ChatRow
  return {
    // Thinking rides with the prose: it belongs to what the model SAID, and
    // leaving it here keeps the tool half tool-only.
    prose: clone((b) => b.type !== 'tool_use'),
    tools: clone((b) => b.type === 'tool_use'),
  }
})

export function groupConsecutiveToolCalls(entries: ChatRow[]): ChatRow[] {
  // Even a single tool call gets the burst chrome (header + collapsible body).
  const MIN_GROUP = 1
  const out: ChatRow[] = []
  let i = 0
  while (i < entries.length) {
    const e = entries[i]!
    // Streaming entry — never group while live; user wants to see it
    // standalone with cursor + partial blocks. Once finalized (JSONL flush
    // replaces it) the next group pass will absorb it normally.
    if (e.__streaming === true) {
      out.push(e)
      i++
      continue
    }
    // Prose + tool_use in one message: the prose becomes its own bubble and the
    // tool heads the burst, so grouping no longer depends on whether the model
    // narrated first. Nothing is hidden — the prose renders exactly as before,
    // just without the tool welded inside it.
    const split = splitProseFromTools(e)
    const head = split ? split.tools : e
    // A widget entry renders standalone (clean visual), never as burst chrome.
    if (isToolOnlyAssistantEntry(head) && !hasWidgetTool(head)) {
      if (split) out.push(split.prose)
      const groupEntries: ChatRow[] = [head]
      let j = i + 1
      while (j < entries.length) {
        const n = entries[j]!
        if (n.__streaming === true) break
        // Continuers — strictly part of the tool-call protocol or UI-invisible.
        // Anything that would render a visible bubble (real user message,
        // visible assistant text) ends the burst so it renders standalone.
        if (n.type === 'user' && isToolResultEntry(n)) { groupEntries.push(n); j++; continue }
        // A question or a plan has its own row, so the calls around it fold as steps.
        if (hasReaderTool(head) || hasReaderTool(n)) break
        if (isToolOnlyAssistantEntry(n)) { groupEntries.push(n); j++; continue }
        // Bookkeeping rows render nothing, so they must not split a tool burst.
        // Match visibility's fallback for new CLI telemetry (api-request*,
        // tools-used, etc.). Invisible rows cannot form a visual burst boundary.
        if (!RENDERABLE_ENTRY_TYPES.has(n.type)) { groupEntries.push(n); j++; continue }
        // Service deliveries remain at their original position. The outer
        // steps fold owns them; absorbing or moving them here loses ordering.
        break
      }
      const toolCount = groupEntries.filter(x => x.type === 'assistant' && isToolOnlyAssistantEntry(x)).length
      if (toolCount >= MIN_GROUP) {
        const synthetic: ChatRow = {
          type: 'tool_group',
          timestamp: head.timestamp,
          uuid: `tool-group-${head.uuid ?? i}`,
          _groupEntries: groupEntries,
        }
        out.push(stableBurst(synthetic))
        i = j
        continue
      }
    }
    out.push(e)
    i++
  }
  return out
}

const fuse = stablePair((target, e) => ({
  ...target,
  ...e,
  message: {
    ...target.message,
    ...e.message,
    // Only the thinking row knows its duration; keep it on its blocks.
    content: contentWithThinkingDuration(target).concat(contentWithThinkingDuration(e)),
  },
  __assistantParts: [...(target.__assistantParts ?? [target]), ...(e.__assistantParts ?? [e])],
}) as ChatRow)

/** Fuse consecutive assistant entries that share the same `message.id` into
 *  one entry by concatenating their `message.content` block arrays.
 *
 *  Why: Claude CLI v2.1.x splits a single model turn into separate JSONL
 *  lines per content block — thinking, text, tool_use each get their own
 *  entry with a fresh `uuid` but the same `message.id`. Without this step
 *  AssistantEntry's `isInvisibleAssistantEntry` check eats the leading
 *  thinking-only entry (empty thinking text + signature only) and the
 *  trailing chain walk can orphan the text-only entry — net effect the
 *  user sees nothing, even though the model emitted real text. Mirrors
 *  the same step in `packages/jsonl-viewer-core/src/utils.ts` so the
 *  pure pipeline (offline tests, `processJsonl`) stays in sync. */
export function mergeAssistantEntriesByMessageId(entries: ChatRow[]): ChatRow[] {
  if (entries.length === 0) return entries
  const out: ChatRow[] = []
  // Cleared on any non-assistant entry so distantly-separated turns that
  // happen to reuse a message.id don't accidentally fuse.
  const idxByMsgId = new Map<string, number>()
  for (const e of entries) {
    if (e.type !== 'assistant') {
      out.push(e)
      idxByMsgId.clear()
      continue
    }
    const msgId = e.message?.id
    if (!msgId) { out.push(e); continue }
    const targetIdx = idxByMsgId.get(msgId)
    if (targetIdx === undefined) {
      out.push(e)
      idxByMsgId.set(msgId, out.length - 1)
      continue
    }
    out[targetIdx] = fuse(out[targetIdx]!, e)
  }
  return out
}
