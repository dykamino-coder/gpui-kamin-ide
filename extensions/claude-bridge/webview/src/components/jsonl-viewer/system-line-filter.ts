import { capabilitiesOf } from '../../../../server/src/shared/engine-capabilities'
// Display-only filter for system/status lines in the chat viewer.
// Hidden entries stay untouched in the JSONL store, counters, exports, and history.

import type { JsonlEntryData } from '../../types/jsonl'
import { compactSummaryText, systemEntryDraws } from './entry-draws'
import { taskNotificationText } from './task-notification'
import { NON_RENDERING_ENTRY_TYPES } from './utils'

/** Returns true iff `entry` draws a system/status row that should be hidden
 *  when the "hide system lines" toggle is active. Non-rendering rows always
 *  return false so they never inflate the hidden-line count. */
export function isHideableSystemLine(entry: JsonlEntryData): boolean {
  if (NON_RENDERING_ENTRY_TYPES.has(entry.type)) return false

  // Automated CLI background task notifications (TaskNotificationEntry).
  if (taskNotificationText(entry) !== null) return true

  // External file edit notices draw as a `.jsonl-entry-system` card;
  // `queued_command` draws as a user prompt and other attachments draw nothing.
  if (entry.type === 'attachment') {
    const att = entry.attachment
    return att?.type === 'edited_text_file' && typeof att.filename === 'string'
  }

  // Pre-compact summary draws as a `.jsonl-entry-system` card paired with compact_boundary.
  // Regular user prompts, GoalResultBlock, unmerged tool results, teammate messages,
  // and `Unknown command:` warnings stay visible.
  if (entry.type === 'user') {
    return Boolean(entry.isCompactSummary && compactSummaryText(entry))
  }

  // Assistant messages and collapsed tool groups are never hidden.
  if (entry.type !== 'system') return false
  if (!systemEntryDraws(entry)) return false

  const sub = entry.subtype
  // Engine and model transitions always stay visible.
  if (sub === 'engine_switch' || sub === 'model_fallback') return false
  // User-invoked slash command output (e.g. /rename, /model) stays visible.
  if (sub === 'local_command') return false
  // Actionable API/rate-limit errors and MCP server startup errors stay visible.
  if (sub === 'api_error' || sub === 'init') return false
  // Error-level notices (quota/429, auth/sign-in, turn failure, missing tools) stay visible.
  if (entry.level === 'error') return false
  // Declarations this start refused (a hook that will not run, a skipped
  // configuration component) are the user's to fix, like a failed MCP start.
  // A chat with other rows shows no trace of a hidden line, so hiding this
  // left a refused project hook invisible. SessionEnd outcomes stay status.
  if (sub === 'hook_summary' && refusedDeclarations(entry)) return false
  // Codex model-reroute notice is a model transition, so keep it visible.
  if (typeof entry.content === 'string' && entry.content.trim().startsWith('Model rerouted from ')) {
    return false
  }

  // Remaining drawable system rows: hook_summary, compact_boundary, away_summary,
  // history_boundary, informational, reconnect/stall/status/hook notices.
  return true
}

function refusedDeclarations(entry: JsonlEntryData): boolean {
  const items = (entry as { hookSummary?: unknown }).hookSummary
  return (
    Array.isArray(items) &&
    items.some((item) => {
      // Older transcripts predate the Bridge relays for these personal hooks.
      // Keep their compatibility report available via Show system lines. A mixed
      // report still surfaces every actionable refusal, including policy failures.
      if (
        capabilitiesOf(entry.engine)?.hookMark &&
        item?.kind === 'hook' && item.source === 'user' &&
        item.reason === 'this engine has no equivalent event' &&
        (item.event === 'PermissionRequest' || item.event === 'TaskCompleted' || item.event === 'TeammateIdle')
      ) return false
      return item?.kind === 'hook' || item?.kind === 'component'
    })
  )
}

/** Count drawable system/status lines in an already visibility-filtered list. */
export function countHideableSystemLines(entries: readonly JsonlEntryData[]): number {
  let count = 0
  for (const entry of entries) {
    if (isHideableSystemLine(entry)) count++
  }
  return count
}
