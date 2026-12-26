// One cell of the hook capability table: what one engine does with one hook
// event. The table (hook-events.ts HOOK_TABLE) is the single source: the
// server's admission derives the execution mode from it, HOOK-CAPABILITIES.md
// repeats its modes (checked by a test), and the hook editor shows its limits.
// Shared with the client pages: no imports beyond shared/.

export type HookMode = 'native' | 'bridge' | 'unavailable'

export interface HookCell {
  /** native: the engine's CLI runs the hook; bridge: Bridge runs it at a fact
   *  it has itself; unavailable: nothing runs, `limit` says why. */
  readonly mode: HookMode
  /** The signal the event comes from. */
  readonly source: string
  /** Input fields a hook receives besides the common ones. */
  readonly fields: string
  /** What a hook's output changes; 'no' when the event is only observed. */
  readonly decides: string
  /** How the cell was checked. A live pass on the stand is the lead's. */
  readonly verified: string
  /** What differs from Claude Code's contract, or why nothing runs. */
  readonly limit?: string
}

/** Covered by the repository's unit suites before this table recorded checks. */
export const UNIT = 'unit; live not recorded in this table'
/** Unit suites only; the live pass on the stand is still to run. */
export const UNIT_PENDING = 'unit; pending live'
/** The live pass of the 1.0.182 candidate on the stand: a stdio MCP server the Bridge client runs asked the chat. */
export const LIVE_1_0_182 = 'unit, a real MCP server process and live on the stand (1.0.182 candidate)'

export function bridge(source: string, fields: string, decides: string, verified: string, limit?: string): HookCell {
  return { mode: 'bridge', source, fields, decides, verified, ...(limit ? { limit } : {}) }
}

export function unavailable(limit: string): HookCell {
  return { mode: 'unavailable', source: 'none', fields: 'none', decides: 'no', verified: 'not applicable', limit }
}

/** A Bridge event with a connected producer: every engine's chat observes it. */
export const BRIDGE_EVENT = bridge("Bridge's own event producer", 'the event payload', 'no', UNIT)
export const NO_PRODUCER = unavailable('Bridge has no producer for this event')

// Reasons shared by the engines Bridge drives through its own tool gateway.
export const NO_CLASSIFIER =
  "Bridge has no auto-mode classifier for this engine: its permission modes are rules and the person's answer, and the client reports a refusal as one reason string that does not tell a person's rejection from a rule or a transport error"
export const NO_SETUP_MODE =
  'Bridge starts this engine without an init or maintenance launch, so there is nothing to report'
export const NO_ADDED_DIRECTORY =
  'a Bridge chat has one workspace folder: this engine has no /add-dir and no register_repo_root request'
export const NO_CONFIG_RELOAD =
  "the settings files are on the client; Bridge receives an account-level sync upload, not a change of this session's file, and has no per-session reload to report or block"
export const NO_CWD_SIGNAL =
  'Bridge keeps the session folder fixed after launch, and the client-side shell tool reports no change of its working directory to the server'
export const NO_FILE_WATCH =
  'the watched files are on the client host: the server cannot watch them and the client sends no file-change message'
export const WORKTREE_CONTRACT =
  "not implemented: Bridge's EnterWorktree tool creates the worktree on the client (hooks see it as PreToolUse and PostToolUse). Claude Code lets this hook create the worktree and return its path; running it after Bridge's own creation would create a second one"
export const WORKTREE_REMOVE =
  'follows WorktreeCreate: only a worktree made by a WorktreeCreate hook is removed through this event'
export const EXPANSION_LIMIT =
  'applies to typed user commands only, excluding Bridge prompt commands, MCP prompts and engine commands'
export const ELICITATION_FIELDS = 'mcp_server_name, message, mode (form or url), url, elicitation_id, requested_schema'
export const ELICITATION_DECIDES =
  'accept, decline or cancel answers before the card, which is then not shown and runs no ElicitationResult; exit 2 or decision:block declines'
/** The Bridge client relays the question of an MCP server it runs (the tools
 *  behind the Bridge gateway) when one chat has a tool call to that server in flight. */
export const CLIENT_ELICITATION_SOURCE =
  "the Bridge client's relay: an MCP server the client runs (the tools behind the Bridge gateway) asks while this chat's tool call to it is in flight"
export const CLIENT_ELICITATION_LIMIT =
  "a question is relayed only when the chat that asks is known: the server asks it on the stream of that chat's call, or one chat alone has a call to that server in flight that does not wait for an answer already; otherwise it is asked in the client's own form and runs no hook; a client or server older than the relay also asks in the client's form"
export const RESULT_FIELDS = 'mcp_server_name, action, content, mode, elicitation_id'
export const RESULT_DECIDES =
  "replaces the person's action and content, or declines (exit 2, decision:block); not run for a request withdrawn before an answer"
export const EXPANSION_FIELDS = 'expansion_type (slash_command), command_name, command_args, command_source, prompt'
export const DISPLAY_SOURCE =
  "a complete assistant message of the chat's journal left for the page in the live tail; history, a restored chat and a reconnect are replay and are not reported"
export const DISPLAY_FIELDS =
  'message_id (the journal record), index (0), final (true), delta (the whole text), turn_id (the journal record of the prompt that opened the turn, when this server run delivered it)'
export const DISPLAY_LIMIT =
  'one call per message after it is complete, as Claude Code runs without a terminal, not per batch of streamed lines; the first successful displayContent in declaration order updates the connected view only (up to 262144 UTF-16 units); the original can appear first and is retained for replay; a message that completes while no page is connected is reported only if the live tail delivers it once a page is back, and not when the page receives it as history; subagent messages are not reported; the default timeout is 600 s as for every hook Bridge runs, not 10 s'
export const TASK_SOURCE = 'TodoWrite approved through the Bridge gateway, with a stable taskId'
export const PERMISSION_LIMIT =
  'updatedInput and updatedPermissions are refused; calls allowed or denied by a rule skip the event'
