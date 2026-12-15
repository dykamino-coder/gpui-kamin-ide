// Antigravity (agy) under Bridge: agy runs its own tool, prompt, start and stop
// hooks, which Bridge adapts to the canonical names; the rest are facts Bridge
// has itself. agy's hook schema has no other callbacks.
import type { CliHookEvent } from './hook-events'
import * as c from './hook-cells'
import { bridge, unavailable, UNIT, type HookCell } from './hook-cells'

const AGY_OUTPUT =
  "agy's own output schema: decision and reason, updatedInput, injectSteps, overwriteResult, terminationBehavior"
const TOOL = 'toolCall id, name and args as tool_use_id, tool_name and tool_input'
const NOT_APPLIED = 'Bridge observes it after agy: the output is not applied'
// The hook mechanism is engine-neutral
// (core/pty/mcp-elicitation.ts), but no component hands it a request of an
// Antigravity chat.
const NO_ELICITATION =
  "nothing delivers an MCP server's question of an Antigravity chat to the Bridge server. agy is an MCP client of the Bridge gateway, and MCP sends elicitation/create from a server to its client, so agy never posts it to the gateway (the gateway's elicitation/create route has no sender). The MCP servers behind the gateway run in the Bridge client, whose MCP host answers their elicitation/create in the client's own dialog: one server process serves every chat of that client, a stdio server's request names no tool call or chat, and no client-to-server message carries the request, so the missing component is a relay in the client's MCP host that attributes the request to the chat whose tool call is in flight and hands it to the server. None of agy's hook callbacks reports a question of a server agy runs itself"

function native(source: string, fields: string, limit?: string): HookCell {
  return { mode: 'native', source, fields, decides: AGY_OUTPUT, verified: UNIT, ...(limit ? { limit } : {}) }
}

export const ANTIGRAVITY_CLI_CELLS: Record<CliHookEvent, HookCell> = {
  PreToolUse: native('agy PreToolUse', TOOL),
  PostToolUse: native('agy PostToolUse', `${TOOL}, tool_response`),
  PostToolUseFailure: native('agy PostToolUse with an error result', TOOL),
  PostToolBatch: unavailable(
    "agy's hook schema has PreToolUse, PostToolUse, PreInvocation, PostInvocation, Stop and SessionStart: none marks the end of a batch of tool calls, and a pause between calls is not a boundary",
  ),
  Notification: bridge(
    'Bridge opens a question card or a plan approval',
    'message, notification_type (elicitation_dialog or permission_prompt)',
    'no',
    UNIT,
    'only the two waits Bridge shows itself; other notification types are not inferred',
  ),
  UserPromptSubmit: native('agy PreInvocation', 'lastUserInput as prompt'),
  UserPromptExpansion: bridge(
    "Bridge's own expansion of a typed user command",
    c.EXPANSION_FIELDS,
    'no',
    c.UNIT_PENDING,
    c.OBSERVED_EXPANSION,
  ),
  SessionStart: native('agy SessionStart', 'conversationId as session_id, cwd'),
  SessionEnd: bridge("Bridge's session teardown", 'reason', 'no', UNIT),
  Stop: native('agy Stop', 'terminationReason'),
  StopFailure: native('agy Stop with terminationReason ERROR', 'error, error_details, last_assistant_message'),
  SubagentStart: bridge("invoke_subagent allowed in agy's PreToolUse", 'agent_id, agent_type', 'no', UNIT, NOT_APPLIED),
  SubagentStop: bridge(
    "the child's Stop for an asynchronous call, PostToolUse for a blocking one",
    'agent_id, agent_type, stop_hook_active (false), last_assistant_message',
    'no',
    UNIT,
    'a block cannot keep the subagent working',
  ),
  PreCompact: bridge(
    "the chat's /compact delivered to agy's terminal",
    'trigger (manual), custom_instructions (empty)',
    'no',
    UNIT,
    'manual only: agy compacting on its own gives no fact before it; a block does not stop the compaction',
  ),
  PostCompact: bridge("agy's compaction step", 'trigger', 'no', UNIT, 'compact_summary is not supplied'),
  PermissionRequest: bridge(
    "Bridge's workspace permission card or plan approval",
    'tool_name, tool_input, tool_use_id',
    'a deny, failure or timeout blocks the call; an allow still needs the person',
    UNIT,
    c.PERMISSION_LIMIT,
  ),
  PermissionDenied: unavailable(c.NO_CLASSIFIER),
  MessageDisplay: bridge(c.DISPLAY_SOURCE, c.DISPLAY_FIELDS, 'no', c.UNIT_PENDING, c.DISPLAY_LIMIT),
  Elicitation: unavailable(NO_ELICITATION),
  ElicitationResult: unavailable(`follows Elicitation: ${NO_ELICITATION}`),
  TaskCreated: bridge(c.TASK_SOURCE, 'task_id, task_subject', 'a block stops the whole replacement', UNIT),
  TaskCompleted: bridge(
    c.TASK_SOURCE,
    'task_id, task_subject',
    'exit 2, a block, a failure or a timeout stops the whole replacement',
    UNIT,
  ),
  TeammateIdle: bridge(
    "a child's Stop with fullyIdle, after its creation receipt",
    'agent_id, agent_type, teammate_name, team_name',
    'no',
    UNIT,
    'a command cannot resume the child or veto its idle state; errors and cancelled jobs give no event',
  ),
  Setup: unavailable(c.NO_SETUP_MODE),
  DirectoryAdded: unavailable(c.NO_ADDED_DIRECTORY),
  InstructionsLoaded: unavailable(
    'Bridge writes one GEMINI.md that agy reads itself; agy reports no load of a file, and a written file is not a loaded one',
  ),
  ConfigChange: unavailable(c.NO_CONFIG_RELOAD),
  CwdChanged: unavailable(c.NO_CWD_SIGNAL),
  FileChanged: unavailable(c.NO_FILE_WATCH),
  WorktreeCreate: unavailable(c.WORKTREE_CONTRACT),
  WorktreeRemove: unavailable(c.WORKTREE_REMOVE),
}
