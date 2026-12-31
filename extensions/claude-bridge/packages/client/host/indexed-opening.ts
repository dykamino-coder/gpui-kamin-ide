import type { CachedSegmentIndex } from '../session/segment-index-cache.js'
import type { SentRecord } from '../session/sent-record.js'
import { historyModel } from '../session/model-label.js'
import { projectAgentReplayRow } from '../session/tools-projection.js'
import { isMainChatUserEntry } from '../session/transcript-roles.js'
import { inputPrompts } from '../session/input-prompts.js'

// Keep at least as many records as a regular mirror opening. Never
// start inside a long tool run, even if its first prompt is much older.
function firstTurn(rows: SentRecord[]): number {
  for (let i = rows.length - 200; i > 0; i--) {
    const row = rows[i]!
    if (!isMainChatUserEntry(row)) continue
    const content = row.message?.content
    const text = Array.isArray(content) && content.length === 1 && content[0]?.type === 'text'
      ? content[0].text : content
    if (typeof text === 'string' && text.trim() && !text.includes('<') && inputPrompts([row]).texts.length) return i
  }
  return 0
}

/** The live agent tree also reads historical launches, follow-ups and
 * notices. Keep its existing projection, skipping order-only links and
 * ordinary tool receipts. This is safe only in verified file order. */
function earlierAgents(rows: SentRecord[], end: number): unknown[] | undefined {
  const calls = new Set<string>()
  const events: unknown[] = []
  let left = 64 * 1024
  for (let i = 0; i < end; i++) {
    const row = rows[i]!
    const blocks = row.message?.content
    // The tree reads ordinary tools' output only for task and teammate
    // notices. Avoid parsing megabytes of plain Read results for markers.
    if (row.type === 'user' && Array.isArray(blocks) && blocks.every(b =>
      b.type === 'tool_result' && !calls.has(b.tool_use_id) && typeof b.content === 'string' &&
      !b.content.includes('<task-notification>') && !b.content.includes('<teammate-message'))) continue
    const record = projectAgentReplayRow(row)
    if (!record.type) continue
    const content = 'message' in record ? record.message.content : undefined
    if (Array.isArray(content)) {
      if (record.type === 'assistant') {
        for (const block of content) calls.add(block.id)
      } else if (content.every(b => b.type === 'tool_result' && !b.content && !calls.has(b.tool_use_id))) continue
    }
    left -= JSON.stringify(record).length
    if (left < 0) return
    events.push(record)
  }
  return events
}

/** The server has already folded the lists, compact segments and cost.
 * Only shorten an ordered history if the cut leaves neither an answer
 * nor a tool pair straddling it. Current, still-open calls stay in full. */
export function indexedOpening(rows: SentRecord[], index: CachedSegmentIndex) {
  if (rows.length <= 200 || index.left?.length || !index.toolUsage || index.counts.length !== index.boundaries.length + 1) return
  const at = firstTurn(rows)
  if (!at) return
  const cut = rows[at]!._pos
  const lists = index.lists as { end?: number } | undefined
  if (cut === undefined || !lists || (index.listsReadTo ?? lists.end ?? -1) < cut) return

  const ids = new Set<string>()
  const answers = new Set<string>()
  const calls = new Set<string>()
  const pending = new Set<string>()
  // The permission selector reads the last mode for its engine and session.
  // Omit an older one only when the same scope has a newer observation.
  const modes = new Set<string>()
  let usage = false
  let end = -1
  let previous: string | null = null
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!
    const compact = row.type === 'system' && row.subtype === 'compact_boundary'
    if (!row.uuid || ids.has(row.uuid) || row.isSidechain || row.subagentId || row.agentId ||
        row._pos === undefined || !Number.isSafeInteger(row._pos) || row._pos < 0 || row._pos < end ||
        !Number.isSafeInteger(row._posEnd) || row._posEnd! <= row._pos ||
        (i && row._ord !== undefined && row._ord <= (rows[i - 1]!._ord ?? -1)) ||
        (i && row.parentUuid !== previous && !(compact && !row.parentUuid))) return
    ids.add(row.uuid)
    previous = row.uuid
    end = row._posEnd!
    if (i === at && pending.size) return
    if (row.permissionMode) {
      const scope = JSON.stringify([row.engine, row.sessionId])
      if (i < at) modes.add(scope)
      else modes.delete(scope)
    }
    if (compact) {
      if (!row.timestamp || !index.boundaries.some(b => b.ts === row.timestamp) ||
          row.compactMetadata?.preservedSegment || row.compactMetadata?.preservedMessages) return
      usage = false
      continue
    }
    if (row.type !== 'assistant' && row.type !== 'user') return
    if (i < at && row.usageKind === 'service') return
    const message = row.message
    if (!message) return
    if (row.type === 'assistant') {
      if (!message.id || (i >= at && answers.has(message.id))) return
      if (i < at) answers.add(message.id)
      else if (message.usage && message.model && message.model !== '<synthetic>' && row.usageKind !== 'service') usage = true
    }
    if (!Array.isArray(message.content)) continue
    for (const block of message.content) {
      if (!block || typeof block !== 'object') return
      if (block.type === 'tool_use') {
        if (!block.id || calls.has(block.id)) return
        calls.add(block.id)
        pending.add(block.id)
      } else if (block.type === 'tool_result' && !pending.delete(block.tool_use_id)) return
    }
  }
  if (!usage || modes.size) return
  const recent = rows.slice(at)
  if (historyModel(recent, '') !== historyModel(rows, '')) return
  const agents = earlierAgents(rows, at)
  if (!agents) return
  const history = inputPrompts(rows, undefined, at)
  if (history.commandBody || JSON.stringify(history.texts).length > 64 * 1024) return
  return { recent, agents, prompts: { before: cut, texts: history.texts } }
}
