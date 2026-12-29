// Which event channels each kind of view is sent, and which of them a hidden
// view is caught up on when it is shown.

/** Per-session firehose channels withheld from customize panels (they render
 *  none of the conversation). Keep in sync with the webview event map — these
 *  are the ones that carry per-entry / per-frame session data. Control events
 *  (mcp-servers-changed, config-ready, toast:route, …) are NOT here; customize
 *  still needs them. */
export const HEAVY_SESSION_CHANNELS = new Set<string>([
  "jsonl-display",
  "jsonl-entries",
  "jsonl-subagent-entries",
  "streaming-entry",
  "streaming-delta",
  "streaming-status",
  "pty-output",
  "pty:data",
])

/** Live-stream channels the TOOLS panels also don't need: plan/todos read only
 *  finalized jsonl (TaskCreate/TodoWrite), and the agent/console views don't
 *  render the MITM stream. These fire ~30×/s during a response, so cloning them
 *  to the four tools panels was pure relay-flood cost on the host thread — the
 *  same kamin:webview:post saturation the freeze work traced. Mirrors the
 *  client-side `streamingOn = role === 'chat'` gate 1:1. (Customize is already
 *  covered by HEAVY_SESSION_CHANNELS above.) */
export const STREAMING_ONLY_CHANNELS = new Set<string>([
  "streaming-entry",
  "streaming-delta",
  "streaming-status",
])

/** Channels whose loss behind a hidden view is REPAIRABLE by `resyncActive()`
 *  (re-send tab:switched + replay the cached JSONL). Missing one of these marks
 *  the view stale so its reveal catches it up. HEAVY_SESSION_CHANNELS are
 *  implicitly included — this set is the non-heavy remainder. */
// The tab list is state too: a view that missed one keeps a stale list and
// cannot reach a chat it does not know (restart 1.0.165). The catch-up sends it.
// So are the cards: one answered in another page must leave this one.
export const RESYNC_ON_REVEAL_CHANNELS = new Set<string>([
  "tab:switched", "tab:list-changed",
  "permission-resolved", "elicitation-resolved", "ask-user-resolved", "mcp-elicitation-resolved",
])

/** Commands belong to the chat and browser shell.
 *  The Agents panel builds its tree from transcript records. */
export const CHAT_ONLY_CHANNELS = new Set<string>(["commands:snapshot", "commands:output"])

/** Diagnostic streams only the customize sections render: the connector test
 *  log and the Logs section (in KaminIDE their own views; the browser shell
 *  shows them inside its chat page, attached as `shell`). An MCP server writing
 *  to stderr kept them flowing to the chat and tools panels, ahead of a chat's
 *  history, while nothing showed them. */
export const CUSTOMIZE_ONLY_CHANNELS = new Set<string>(["mcp:test-log", "mcp:test-log-cleared", "logs:entry", "logs:cleared"])
