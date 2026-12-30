// Whether a row's renderer draws anything (INC-2026-0071 / BR-22).
//
// Several entry components decide to render nothing only once they are mounted
// (AssistantEntry with no visible block, SystemEntry for bookkeeping subtypes or
// empty content, CompactSummaryEntry without text, an empty tool group).
// JsonlEntry used to return their vnode anyway, so the viewer mounted an empty
// wrapper for the row and counted it as drawn. These checks are the single
// source for both: the components bail out with them, and JsonlEntry returns
// null up front, which is what the drawable render window counts.

import { promptDisplayText, promptEnding, promptEndingText } from '@kamin/bridge-submissions'
import type { ChatBlock, ChatRow } from './chat-row.js'
import { setupWarning } from './services/codex.js'
import { providerNetworkFailure } from './turn-end-notice.js'

const NOTICE_STOP_REASONS = new Set(['refusal', 'max_tokens', 'model_context_window_exceeded'])

/** AssistantEntry draws a body unless every block is empty text/thinking and
 *  the row carries no abnormal stop/abort status. */
export function assistantHasVisibleContent(entry: ChatRow): boolean {
  if (entry.isAbortedMidStream === true) return true
  const stop = entry.message?.stop_reason
  if (typeof stop === 'string' && NOTICE_STOP_REASONS.has(stop)) return true
  const content = entry.message?.content
  if (!Array.isArray(content)) return true
  return content.some(assistantBlockDraws)
}

/** Keep the standalone renderer, history filter and tool grouping in sync. */
export function assistantBlockDraws(block: ChatBlock): boolean {
  if (!block?.type) return false
  if (block.type === 'thinking') return !!block.thinking?.trim()
  if (block.type === 'text') return !!block.text?.trim()
  // Media, tool blocks and ContentBlocks' labelled fallback are visible.
  return true
}

/** The line of a prompt that ended before the model was called. The CLI prints
 *  the hook's whole command into the row; the reader needs the reason, and the
 *  message itself where it did not stay. Plain text: a hook wrote part of it. */
export function endedPromptLine(entry: ChatRow): string | undefined {
  const ended = promptEnding(entry)
  if (!ended) return undefined
  const prompt = ended.kept ? '' : promptDisplayText(ended.prompt ?? '')
  return prompt ? `${promptEndingText(ended)}\n\n${prompt}` : promptEndingText(ended)
}

/** SystemEntry's own null conditions. */
export function systemEntryDraws(entry: ChatRow): boolean {
  const sub = entry.subtype
  // Older journals persisted transient transport notices. The turn's actual
  // outcome (an answer or a terminal error) is already a separate record.
  if (!sub && entry.level === 'warning' && entry.uuid?.startsWith('notice:') &&
      typeof entry.content === 'string' && providerNetworkFailure(entry.content)) return false
  if (sub === 'compact_boundary' || sub === 'engine_switch' || sub === 'api_error' || sub === 'model_fallback')
    return true
  if (sub === 'turn_duration') return false
  if (sub === 'task_notification' || sub === 'permissions_reset' || setupWarning(sub) || entry.level === 'error') return true
  if (sub === 'hook_summary') {
    const items = (entry as { hookSummary?: unknown[] }).hookSummary
    return Array.isArray(items) && items.length > 0
  }
  if (sub === 'init') {
    const errs = (entry as { mcp_server_errors?: unknown[] }).mcp_server_errors
    return Array.isArray(errs) && errs.length > 0
  }
  const content = entry.content
  return typeof content === 'string' ? content.trim().length > 0 : !!(content || entry.message?.content)
}

/** The Claude CLI's note to the model between the summary's opening line and the
 *  summary itself: the list of tools used so far. */
const SUMMARY_NOTE = /^([^\n<]*\n\s*)<(system-reminder|tools-used-before-summary)>[\s\S]*?<\/\2>\s*/

/** Text a compact-summary row shows; empty means it draws nothing. */
export function compactSummaryText(entry: ChatRow): string {
  const content = entry.message?.content
  const text = Array.isArray(content)
    ? (content as ChatBlock[]).filter((b) => b.type === 'text').map((b) => b.text || '').join('\n\n')
    : typeof content === 'string' ? content : ''
  return text.trim().replace(SUMMARY_NOTE, '$1')
}

/** A tool group draws only when it wraps at least one call. */
export function toolGroupDraws(entry: ChatRow): boolean {
  const group = (entry as { _groupEntries?: unknown[] })._groupEntries
  return Array.isArray(group) && group.length > 0
}
