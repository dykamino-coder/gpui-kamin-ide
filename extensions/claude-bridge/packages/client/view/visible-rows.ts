// Which of a segment's rows the chat shows, and which prompts an interruption or
// a skipped question marks. Nothing here draws.

import { NON_RENDERING_ENTRY_TYPES } from '../session/transcript-noise.js'
import { mergeConsecutiveCliEntries } from './cli-command-merge.js'
import { groupConsecutiveToolCalls, mergeAssistantEntriesByMessageId, surfaceNarrationThinking } from './group-rows.js'
import { isInvisibleAssistantEntry, isToolResultEntry, RENDERABLE_ENTRY_TYPES } from './row-kinds.js'
import type { ChatRow, ChatBlock } from './chat-row.js'
import { tellFailedHooks } from './services/failed-hooks.js'
import { feedKind, hiddenContext } from './services/index.js'
import { abortedTurn } from './services/codex.js'
import { systemEntryDraws } from './entry-draws.js'

export interface CompactSegmentRange {
  from: number
  to: number
  /** Rows inside the range that the chat left with /rewind. */
  left?: ReadonlySet<string> | undefined
}

/** Report each unknown CLI entry type once while keeping it out of render slots. */
const warnedUnknownTypes = new Set<string>()

// Slice before grouping. Every derived row belongs to this segment, including
// tools with no UUID. Filter sidechains before a wrapper can erase their marker.
export function groupChatSegment(entries: ChatRow[]): ChatRow[] {
  const main = entries.some(e => e.isSidechain) ? entries.filter(e => !e.isSidechain) : entries
  return groupConsecutiveToolCalls(
    mergeConsecutiveCliEntries(surfaceNarrationThinking(mergeAssistantEntriesByMessageId(tellFailedHooks(main)))),
  )
}

export interface VisibilityCtx {
  toolResults: Map<string, any> | undefined
  isLatestSegment: boolean
  chainUuids: Set<string> | null
}

export function entryIsVisible(e: ChatRow, ctx: VisibilityCtx): boolean {
  // MITM streaming entry. Use `!== undefined` (not `=== true`) so the brief
  // gap between `message_stop` (flips __streaming to false) and the JSONL
  // watcher delivering the canonical replacement does not flicker the
  // bubble. EXCEPT: side-quest streams (Haiku title generator, sub-agent,
  // classifier) are not written to JSONL by CLI at all — leaving them
  // visible turns the streaming stub into a permanent ghost (visible until
  // page reload). Hide them in the main viewer; the Subagent panel can show
  // them separately if needed.
  if (e.__streaming !== undefined) {
    if (e.isSidechain) return false
    // A SETTLED synthetic turn — the CLI's "No response requested." after a
    // slash command, or an empty/thinking-only turn — must stay hidden even as
    // a streaming stub. Its canonical JSONL twin is filtered at line 98, so
    // surfacing the stub is a ghost bubble: it becomes the chat's visible
    // "last message" while the console (no terminal output for it) still shows
    // the real prior reply, and the two panels disagree. `isInvisibleAssistantEntry`
    // also recognizes exact service responses while streaming, but keeps
    // live empty stubs visible until their content arrives.
    if (e.type === 'assistant' && isInvisibleAssistantEntry(e)) return false
    return true
  }
  // A stored row of a subagent, by the server's own mark: during a replay and in
  // an older segment there is no chain to tell it by.
  if (e.isSidechain) return false
  if (e.type === 'history_gap') return true
  // Bookkeeping rows have no rendering path — counting them as "visible" let a
  // run of them eat the whole render window and blank the chat (see the list).
  if (NON_RENDERING_ENTRY_TYPES.has(e.type)) return false
  // A type nobody draws yet. Counted as visible, a new service type of the CLI
  // took the places of the render window; one warning a type tells of it instead.
  if (!RENDERABLE_ENTRY_TYPES.has(e.type)) {
    if (!warnedUnknownTypes.has(e.type)) {
      warnedUnknownTypes.add(e.type)
      console.warn(`[jsonl] unknown entry type "${e.type}" — hidden (no renderer)`)
    }
    return false
  }
  if (hiddenContext(e)) return false
  if (e.type === 'attachment') return true
  if (e.type === 'system') return systemEntryDraws(e)
  if (e.type === 'assistant' && isInvisibleAssistantEntry(e)) return false
  // Chain membership — orphans (cancelled prompts, dead /branch siblings)
  // are CLI-hidden, so we hide them too. Entries without uuid fall through.
  if (ctx.isLatestSegment && ctx.chainUuids && (e.type === 'user' || e.type === 'assistant')) {
    const u = e.uuid
    if (typeof u === 'string' && !ctx.chainUuids.has(u)) return false
  }
  if (e.type === 'user') {
    if (isToolResultEntry(e) && ctx.toolResults && ctx.toolResults.size > 0) {
      const content = e.message?.content
      if (Array.isArray(content)) {
        const allMerged = content.every(
          (b) => b.type !== 'tool_result' || (b.tool_use_id && ctx.toolResults!.has(b.tool_use_id)),
        )
        if (allMerged) return false
      }
    }
  }
  return true
}

export function isApiErrorEntry(e: ChatRow): boolean {
  return e.type === 'system' && e.subtype === 'api_error'
}

function textOfUserEntry(e: ChatRow): string {
  if (e.type !== 'user') return ''
  const c = e.message?.content
  if (typeof c === 'string') return c.trim()
  if (Array.isArray(c)) {
    for (const b of c as ChatBlock[]) {
      if (b.type === 'text' && typeof b.text === 'string') return b.text.trim()
    }
  }
  return ''
}

export function isInterruptUserEntry(e: ChatRow): boolean {
  if (e.submissionId) return false
  const t = textOfUserEntry(e)
  return t === '[Request interrupted by user]' || t === '[Request interrupted by user for tool use]'
}

/** What AskUserWidget.tsx sends when the user clicks Skip on an
 *  AskUserQuestion elicitation. CLI surfaces it as a user-type entry,
 *  which would render as a bogus duplicate bubble — fold it into a
 *  "skipped" badge on the preceding user prompt instead. */
export function isSkippedUserEntry(e: ChatRow): boolean {
  return textOfUserEntry(e) === '[Skipped by user]'
}

/** A CLI can report a generic stop while closing. The Bridge notice follows
 * the turn's last record, sometimes after bookkeeping or a final tool result.
 * Keep the stop for timing, but let the known cause speak for it in the feed. */
export function replacedStops(rows: ChatRow[]): Set<ChatRow> {
  const replaced = new Set<ChatRow>()
  for (let i = rows.length - 1; i >= 0; i--) {
    const notice = rows[i]!
    if (notice.type !== 'system' || notice.subtype !== 'turn_interrupted') continue
    for (let j = i - 1; j >= 0; j--) {
      const row = rows[j]!
      if (row.type === 'system' && row.subtype === 'turn_interrupted') break
      if (isInterruptUserEntry(row) || (row.type === 'system' && row.content === 'Interrupted by user') ||
          (!row.submissionId && abortedTurn(textOfUserEntry(row)))) {
        replaced.add(row)
        continue
      }
      if (row.type === 'assistant' || feedKind(row) === 'human') break
    }
  }
  return replaced
}

/** Tag the user-prompt entry that immediately precedes an
 *  [interrupt]/[skipped] marker so the renderer can show a badge on it. */
export function buildInterruptSkipFlags(merged: ChatRow[], replaced?: ReadonlySet<ChatRow>): {
  interruptFlags: Set<ChatRow>
  skippedFlags: Set<ChatRow>
} {
  const interruptFlags = new Set<ChatRow>()
  const skippedFlags = new Set<ChatRow>()
  // Markers are rare and reading who wrote a row is not cheap: look for the
  // prompt from the marker back instead of classifying every row of the chat.
  for (const [i, e] of merged.entries()) {
    const flags = isInterruptUserEntry(e) ? interruptFlags : isSkippedUserEntry(e) ? skippedFlags : undefined
    if (!flags || replaced?.has(e)) continue
    for (let j = i - 1; j >= 0; j--) {
      const row = merged[j]!
      if (row.type !== 'user' || isInterruptUserEntry(row) || isSkippedUserEntry(row) || feedKind(row) !== 'human') continue
      flags.add(row)
      break
    }
  }
  return { interruptFlags, skippedFlags }
}
