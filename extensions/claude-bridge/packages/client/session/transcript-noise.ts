/** What a transcript holds that the chat never draws, shared by the chat
 *  (webview) and the server's segment counts, so the segment pill and the
 *  viewer agree on what counts.
 *
 *  `JsonlEntry` renders exactly user / assistant / system / attachment /
 *  tool_group; every other type returns null, so every other type the CLI
 *  writes MUST be here. When one isn't, it counts as "visible" while drawing
 *  nothing: it eats the render window (a blank chat once: hundreds of per-turn
 *  `ai-title` rows filled the 150-entry window), splits tool bursts in two and
 *  inflates the segment-tab counts. `mode` got away once (542 in one session).
 *  Two copies of this list drifted twice; this is the one list. */
export const NON_RENDERING_ENTRY_TYPES: ReadonlySet<string> = new Set([
  'last-prompt',
  'permission-mode',
  'queue-operation',
  'file-history-snapshot',
  'ai-title',
  'custom-title',
  'agent-name',
  'summary',
  'mode',
  'todo-snapshot',
  'compact-summary',
  'tool-call-error',
  'attribution-snapshot',
  'agent-color',
  'agent-setting',
  'tag',
  'task-summary',
  'pr-link',
  'worktree-state',
  'content-replacement',
  'progress',
  'speculation-accept',
  // CLI 2.1.313+ ownership/resume/REPL bookkeeping.
  'session-owner',
  'resume-head-vouch',
  'repl-mode',
  'api-request',
  'api-request-shape',
  'api-request-blob',
  'api-request-resumed',
  'api-request-route',
  'cost-state',
  'atis-latch',
  'tools-used',
  // CLI 2.1.323+ session lineage and data-flow bookkeeping.
  'derived-from',
  'data-flow-records',
  'data-flow-incomplete',
])

/** CLI-synthesised strings that never render as speech bubbles: the CLI's
 *  `SYNTHETIC_MESSAGES` (utils/messages.ts) plus the NO_CONTENT_MESSAGE
 *  placeholder and the missing-tool_result stub. A turn of only these is
 *  invisible. */
export const SYNTHETIC_USER_TEXTS: ReadonlySet<string> = new Set([
  '[Request interrupted by user]',
  '[Request interrupted by user for tool use]',
  '[Skipped by user]',
  'No response requested.',
  '(no content)',
  '[Tool result missing due to internal error]',
])

/** CLI-synthesised prefixes after a rejection or plan change. */
export const SYNTHETIC_USER_PREFIXES: readonly string[] = [
  "The user doesn't want to take this action right now.",
  "The user doesn't want to proceed with this tool use.",
  'Permission for this tool use was denied.',
  'Permission to use ', // AUTO_REJECT_MESSAGE / DONT_ASK_REJECT_MESSAGE
  'The agent proposed a plan that was rejected by the user.',
]
export function isSyntheticUserText(raw: string): boolean {
  const t = raw.trim()
  if (!t) return false
  if (SYNTHETIC_USER_TEXTS.has(t)) return true
  for (const p of SYNTHETIC_USER_PREFIXES) if (t.startsWith(p)) return true
  return false
}
