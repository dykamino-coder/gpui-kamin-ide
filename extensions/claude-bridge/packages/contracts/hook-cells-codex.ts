// ChatGPT (codex) under Bridge: codex's own hook transport is not connected,
// so every event here is a fact Bridge has itself — the tool gateway, the
// app-server's notifications and requests, or Bridge's own action.
import type { CliHookEvent } from './hook-events.js'
import * as c from './hook-cells.js'
import { bridge, unavailable, UNIT, type HookCell } from './hook-cells.js'

const TOOL = 'tool_name, tool_input, tool_use_id (from the MCP call)'
const GATE = 'a tool call at the Bridge MCP gateway'
const TOOL_OUTPUT =
  'allow, block or error; PreToolUse updatedInput runs the call with the new arguments, PostToolUse updatedToolOutput/updatedMCPToolOutput replaces the result, additionalContext is added to it; ask waits for the chat permission card'
const NOT_APPLIED = 'Bridge observes it after codex: the output is not applied'

export const CODEX_CLI_CELLS: Record<CliHookEvent, HookCell> = {
  PreToolUse: bridge(GATE, TOOL, TOOL_OUTPUT, UNIT),
  PostToolUse: bridge(`${GATE} returned`, `${TOOL}, tool_response`, TOOL_OUTPUT, UNIT),
  PostToolUseFailure: bridge(`${GATE} failed`, TOOL, TOOL_OUTPUT, UNIT),
  PostToolBatch: unavailable(
    "the app-server reports each tool item, not where the model's batch ends or when the next model request starts; a pause between items is not a boundary",
  ),
  Notification: bridge(
    'Bridge opens a question card or a plan approval',
    'message, notification_type (elicitation_dialog or permission_prompt)',
    'no',
    UNIT,
    'only the two waits Bridge shows itself; other notification types are not inferred',
  ),
  UserPromptSubmit: bridge(
    'Bridge, before it hands the prompt to codex',
    'prompt',
    'blocks the prompt; additionalContext',
    UNIT,
  ),
  UserPromptExpansion: bridge(
    "Bridge's own expansion of a typed user command",
    c.EXPANSION_FIELDS,
    'blocks the expansion; additionalContext',
    c.UNIT_PENDING,
    c.EXPANSION_LIMIT,
  ),
  SessionStart: bridge(
    'thread start, resume, clear or completed compaction',
    'source (startup, resume, clear or compact)',
    'cannot block. Successful foreground hooks add additionalContext or plain stdout once to the next accepted turn in declaration order',
    'unit and simulated app-server',
    'the first turn waits up to 5 s from SessionStart. Hooks keep their own timeouts. Late rules accompany the next turn',
  ),
  SessionEnd: bridge("Bridge's session teardown", 'reason', 'no', UNIT),
  Stop: bridge('codex turn/completed', 'stop_hook_active (false)', 'no', UNIT, 'a block cannot continue the turn'),
  StopFailure: bridge('codex turn/completed, failed', 'error, error_details, last_assistant_message', 'no', UNIT),
  SubagentStart: bridge(
    'a turn of a subagent thread the session owns started',
    'agent_id, agent_type',
    'no',
    UNIT,
    NOT_APPLIED,
  ),
  SubagentStop: bridge(
    "that turn ended, or the subagent's thread ended mid-turn",
    'agent_id, agent_type, stop_hook_active (false), last_assistant_message',
    'no',
    UNIT,
    'a block cannot keep the subagent working',
  ),
  PreCompact: bridge(
    "the chat's /compact, or codex's compaction item started",
    'trigger, custom_instructions (empty)',
    'no',
    UNIT,
    'a block does not stop the compaction',
  ),
  PostCompact: bridge("codex's compaction item completed", 'trigger', 'no', UNIT, 'compact_summary is not supplied'),
  PermissionRequest: bridge(
    "Bridge's workspace permission card or plan approval",
    TOOL,
    'a deny, failure or timeout blocks the call; an allow still needs the person',
    UNIT,
    c.PERMISSION_LIMIT,
  ),
  PermissionDenied: unavailable(c.NO_CLASSIFIER),
  MessageDisplay: bridge(c.DISPLAY_SOURCE, c.DISPLAY_FIELDS, 'displayContent replaces live text', c.UNIT_PENDING, c.DISPLAY_LIMIT),
  Elicitation: bridge(
    `codex's mcpServer/elicitation/request (an MCP server or app that codex runs asks the person), and ${c.CLIENT_ELICITATION_SOURCE}`,
    c.ELICITATION_FIELDS,
    c.ELICITATION_DECIDES,
    `${c.LIVE_1_0_182}: a form question accepted on the card; a command hook that answered alone ran once and opened no card`,
    `client relay: ${c.CLIENT_ELICITATION_LIMIT}; codex's device verification requests are declined without a hook`,
  ),
  ElicitationResult: bridge(
    "the person's answer on the chat card of that request",
    c.RESULT_FIELDS,
    c.RESULT_DECIDES,
    `${c.LIVE_1_0_182}: ran once after the person answered the card`,
  ),
  TaskCreated: bridge(c.TASK_SOURCE, 'task_id, task_subject', 'a block stops the whole replacement', UNIT),
  TaskCompleted: bridge(
    c.TASK_SOURCE,
    'task_id, task_subject',
    'exit 2, a block, a failure or a timeout stops the whole replacement',
    UNIT,
  ),
  TeammateIdle: bridge(
    'an owned child thread went from active to idle',
    'agent_id, agent_type, teammate_name, team_name',
    'no',
    UNIT,
    'a command cannot resume the child or veto its idle state',
  ),
  Setup: unavailable(c.NO_SETUP_MODE),
  DirectoryAdded: unavailable(c.NO_ADDED_DIRECTORY),
  InstructionsLoaded: unavailable(
    'Bridge merges the synced CLAUDE.md and AGENTS.md into one developer-instructions text, and codex reports no load of a file (path, scope, reason) for it or for the files it reads itself',
  ),
  ConfigChange: unavailable(c.NO_CONFIG_RELOAD),
  CwdChanged: unavailable(c.NO_CWD_SIGNAL),
  FileChanged: unavailable(c.NO_FILE_WATCH),
  WorktreeCreate: unavailable(c.WORKTREE_CONTRACT),
  WorktreeRemove: unavailable(c.WORKTREE_REMOVE),
}
