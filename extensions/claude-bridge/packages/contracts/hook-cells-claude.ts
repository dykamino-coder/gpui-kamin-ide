// Claude Code runs all of its hook events itself; Bridge passes the
// declarations to the CLI unchanged and runs none of them a second time.
// Fields and decisions as the hooks reference describes them.
import type { CliHookEvent } from './hook-events.js'
import type { HookCell } from './hook-cells.js'

const TOOL = 'tool_name, tool_input, tool_use_id'
const CLIENT_MCP =
  "the CLI runs it for MCP servers it connects to; a server the Bridge client runs does not reach the CLI: the client relays its question and Bridge runs the command and http declarations itself (prompt and agent declarations do not run for it); a question is relayed only when the chat that asks is known: the server asks it on the stream of that chat's call, or one chat alone has a call to that server in flight that does not wait for an answer already; otherwise it is asked in the client's own form and runs no hook"

/** [input fields, what the hook decides, what differs under Bridge]. */
const rows: Record<CliHookEvent, readonly [string, string, string?]> = {
  PreToolUse: [
    TOOL,
    "blocks the tool call; permission decision: ask waits for the chat permission card in every mode, with the hook's reason",
  ],
  PostToolUse: [`${TOOL}, tool_response`, 'cannot block (the tool ran); block is feedback to the model'],
  PostToolUseFailure: [TOOL, 'cannot block (the tool failed); feedback to the model'],
  PostToolBatch: ['tool_calls[]', 'additionalContext; block stops the loop before the next model call'],
  Notification: ['message, title, notification_type', 'no'],
  UserPromptSubmit: ['prompt', 'blocks the prompt; additionalContext'],
  UserPromptExpansion: [
    'expansion_type, command_name, command_args, command_source, prompt',
    'blocks the expansion; additionalContext',
  ],
  SessionStart: ['source', 'cannot block; adds context'],
  SessionEnd: ['reason', 'no'],
  Stop: ['stop_hook_active, last_assistant_message', 'block keeps the model from stopping'],
  StopFailure: ['error, error_details, last_assistant_message', 'no (output and exit code are ignored)'],
  SubagentStart: ['agent_id, agent_type', 'cannot block'],
  SubagentStop: [
    'agent_id, agent_type, agent_transcript_path, stop_hook_active, last_assistant_message',
    'block keeps the subagent from stopping',
  ],
  PreCompact: ['trigger, custom_instructions', 'blocks the compaction'],
  PostCompact: ['trigger, compact_summary', 'no'],
  PermissionRequest: [`${TOOL}, permission_suggestions`, 'allow or deny through its decision object'],
  PermissionDenied: [`${TOOL}, reason`, 'retry tells the model it may try again'],
  MessageDisplay: ['turn_id, message_id, index, final, delta', 'displayContent replaces the text on screen'],
  Elicitation: [
    'mcp_server_name, message, mode, url, elicitation_id, requested_schema',
    'accept, decline or cancel before the dialog; exit 2 declines',
    CLIENT_MCP,
  ],
  ElicitationResult: [
    'mcp_server_name, action, content, mode, elicitation_id',
    "replaces the person's action and content; exit 2 declines",
    CLIENT_MCP,
  ],
  TaskCreated: ['task_id, task_subject', 'exit 2 rolls the creation back'],
  TaskCompleted: ['task_id, task_subject', 'exit 2 keeps the task from completing'],
  TeammateIdle: ['teammate_name, team_name', 'exit 2 keeps the teammate working'],
  Setup: ['trigger', 'no'],
  DirectoryAdded: ['directory, source', 'no (the directory is already added)'],
  InstructionsLoaded: ['file_path, memory_type, load_reason, globs, trigger_file_path, parent_file_path', 'no'],
  ConfigChange: ['source, file_path', 'block skips the reload (not for policy settings)'],
  CwdChanged: ['old_cwd, new_cwd', 'watchPaths; cannot block'],
  FileChanged: ['file_path, event', 'watchPaths; cannot block'],
  WorktreeCreate: ['name', 'the hook creates the worktree and returns its path; a failure fails the creation'],
  WorktreeRemove: ['worktree_path', 'a failing hook keeps the worktree while its directory exists'],
}

// Events Bridge itself ran for Claude in a live pass: the questions of an MCP
// server the Bridge client runs (CLIENT_MCP), which never reach the CLI.
const LIVE: Partial<Record<CliHookEvent, string>> = {
  Elicitation:
    'unit, a real MCP server process and live on the stand (1.0.182 candidate), for a server the Bridge client runs: a form question accepted, one declined, a URL question answered; a command hook that answered alone ran once and opened no card',
}

export const CLAUDE_CLI_CELLS = Object.fromEntries(
  Object.entries(rows).map(([event, [fields, decides, limit]]) => [
    event,
    {
      mode: 'native',
      source: 'Claude Code CLI',
      fields,
      decides,
      verified: LIVE[event as CliHookEvent] ?? 'run by the CLI; Bridge only relays the declaration',
      ...(limit ? { limit } : {}),
    } satisfies HookCell,
  ]),
) as Record<CliHookEvent, HookCell>
