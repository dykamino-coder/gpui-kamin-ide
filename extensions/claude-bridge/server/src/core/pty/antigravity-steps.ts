// How each Antigravity trajectory step type appears in the unified journal.
// transcript.jsonl writes one line per step: {step_index, source, type, status,
// created_at, model, input_tokens, cache_read_tokens, output_tokens, content,
// thinking, error, error_code, exit_code, tool_calls[{name, args}], media,
// truncated_fields}. type/status/source are the CLI's enum names without the
// CORTEX_STEP_TYPE_/STATUS_/SOURCE_ prefix (agy 1.5.24).

export type StepKind =
  /** The user's message. */
  | 'user'
  /** A model response: text, thinking, tool calls and the response's tokens. */
  | 'planner'
  /** Context the CLI gave the model (system/agent messages, rules, history,
   *  side outputs): kept in the journal, hidden in the chat like Claude's meta lines. */
  | 'context'
  /** An error the CLI reported in the conversation. */
  | 'error'
  /** The conversation was compacted here. */
  | 'compact'
  /** Bookkeeping without content for the reader. */
  | 'silent'
  /** The result of a tool: pairs with the earliest unanswered call made before it. */
  | 'tool'

const SPECIAL: Record<string, StepKind> = {
  CONFIG: 'context',
  USER_INPUT: 'user',
  PLANNER_RESPONSE: 'planner',
  SYSTEM_MESSAGE: 'context',
  EPHEMERAL_MESSAGE: 'context',
  DIRECTORY_RULES: 'context',
  CONVERSATION_HISTORY: 'context',
  KNOWLEDGE_ARTIFACTS: 'context',
  KI_INSERTION: 'context',
  CODE_ACKNOWLEDGEMENT: 'context',
  LINT_DIFF: 'context',
  SUGGESTED_RESPONSES: 'context',
  BRAIN_UPDATE: 'context',
  KNOWLEDGE_GENERATION: 'context',
  MEMORY: 'context',
  ERROR_MESSAGE: 'error',
  CHECKPOINT: 'compact',
  FINISH: 'silent',
  DUMMY: 'silent',
  CIDER_AGENT_DUMMY: 'silent',
}

/** Every value of CortexStepType in the pinned agy 1.5.24 descriptor.
 * UNSPECIFIED is a sentinel, displayed through the unsupported-step fallback. */
export const ANTIGRAVITY_STEP_TYPES: readonly string[] = [
  'UNSPECIFIED',
  'CONFIG',
  'DUMMY',
  'FINISH',
  'MQUERY',
  'CODE_ACTION',
  'GIT_COMMIT',
  'GREP_SEARCH',
  'VIEW_CODE_ITEM',
  'ERROR_MESSAGE',
  'RUN_COMMAND',
  'FIND',
  'SUGGESTED_RESPONSES',
  'COMMAND_STATUS',
  'READ_URL_CONTENT',
  'VIEW_CONTENT_CHUNK',
  'SEARCH_WEB',
  'MCP_TOOL',
  'CLIPBOARD',
  'VIEW_FILE_OUTLINE',
  'LIST_RESOURCES',
  'READ_RESOURCE',
  'LINT_DIFF',
  'RUN_EXTENSION_CODE',
  'TRAJECTORY_SEARCH',
  'READ_TERMINAL',
  'CODE_SEARCH',
  'NOTIFY_USER',
  'CODE_ACKNOWLEDGEMENT',
  'INTERNAL_SEARCH',
  'GENERATE_IMAGE',
  'CONVERSATION_HISTORY',
  'KNOWLEDGE_ARTIFACTS',
  'SEND_COMMAND_INPUT',
  'SYSTEM_MESSAGE',
  'WAIT',
  'KI_INSERTION',
  'INVOKE_SUBAGENT',
  'GENERIC',
  'RPC_ACTION',
  'ASK_QUESTION',
  'DIRECTORY_RULES',
  'TOOL_SEARCH',
  'USER_INPUT',
  'PLANNER_RESPONSE',
  'VIEW_FILE',
  'LIST_DIRECTORY',
  'CHECKPOINT',
  'FILE_CHANGE',
  'DELETE_DIRECTORY',
  'MOVE',
  'EPHEMERAL_MESSAGE',
  'COMPILE_APPLET',
  'INSTALL_APPLET_DEPENDENCIES',
  'INSTALL_APPLET_PACKAGE',
  'RESTART_DEV_SERVER',
  'SHELL_EXEC',
  'LINT_APPLET',
  'WRITE_BLOB',
  'SET_UP_FIREBASE',
  'DEPLOY_FIREBASE',
  'SET_UP_CLOUD_SQL',
  'CLOUD_SQL_UPDATE_SCHEMA',
  'CLOUD_SQL_EXECUTE_SQL',
  'AGENCY_TOOL_CALL',
  'CIDER_AGENT_DUMMY',
  'BUILD_CLEANER',
  'EDIT_NOTEBOOK',
  'READ_NOTEBOOK',
  'EXECUTE_NOTEBOOK',
  'PROPOSE_AI_COMMENTS',
  'START_CODE_REVIEW',
  'BLAZE_BUILD_TARGETS',
  'BLAZE_TEST_TARGETS',
  'MOMA',
  'RETRIEVE_CONTENT',
  'CRITIQUE',
  'FINDINGS',
  'PLAN_INPUT',
  'COMPILE',
  'PROPOSE_CODE',
  'MEMORY',
  'RETRIEVE_MEMORY',
  'MANAGER_FEEDBACK',
  'TOOL_CALL_PROPOSAL',
  'TOOL_CALL_CHOICE',
  'TRAJECTORY_CHOICE',
  'POST_PR_REVIEW',
  'FIND_ALL_REFERENCES',
  'BRAIN_UPDATE',
  'OPEN_BROWSER_URL',
  'PROPOSAL_FEEDBACK',
  'EXECUTE_BROWSER_JAVASCRIPT',
  'LIST_BROWSER_PAGES',
  'CAPTURE_BROWSER_SCREENSHOT',
  'CLICK_BROWSER_PIXEL',
  'CAPTURE_BROWSER_CONSOLE_LOGS',
  'READ_BROWSER_PAGE',
  'BROWSER_GET_DOM',
  'BROWSER_INPUT',
  'BROWSER_MOVE_MOUSE',
  'BROWSER_SELECT_OPTION',
  'BROWSER_SCROLL_UP',
  'BROWSER_SCROLL_DOWN',
  'BROWSER_CLICK_ELEMENT',
  'BROWSER_PRESS_KEY',
  'TASK_BOUNDARY',
  'BROWSER_SUBAGENT',
  'BROWSER_SCROLL',
  'KNOWLEDGE_GENERATION',
  'BROWSER_RESIZE_WINDOW',
  'BROWSER_DRAG_PIXEL_TO_PIXEL',
  'BROWSER_MOUSE_WHEEL',
  'BROWSER_MOUSE_UP',
  'BROWSER_MOUSE_DOWN',
  'WORKSPACE_API',
  'BROWSER_LIST_NETWORK_REQUESTS',
  'BROWSER_GET_NETWORK_REQUEST',
  'BROWSER_REFRESH_PAGE',
]
const KNOWN = new Set(ANTIGRAVITY_STEP_TYPES)

/** The kind of a known step type; null for a type this Bridge does not know
 *  (shown as a tool step: a new tool is the likeliest new type). */
export function stepKind(type: string): StepKind | null {
  if (type === 'UNSPECIFIED') return null
  return KNOWN.has(type) ? (SPECIAL[type] ?? 'tool') : null
}

/** A step still being produced: its final line follows. */
export const UNFINISHED_STATUSES: ReadonlySet<string> = new Set([
  'GENERATING',
  'QUEUED',
  'PENDING',
  'RUNNING',
  'WAITING',
])
/** A finished step; CLEARED (rewound away) and INVALID are not shown. */
export const FINISHED_STATUSES: ReadonlySet<string> = new Set(['DONE', 'ERROR', 'CANCELED', 'INTERRUPTED'])
export const HIDDEN_STATUSES: ReadonlySet<string> = new Set(['CLEARED', 'INVALID'])

/** The user's own text: agy wraps it in <USER_REQUEST> next to the local time
 *  and setting changes it adds for the model (live agy 1.5.20). */
export function userRequest(content: string, modeCommands: readonly string[] = []): string {
  const match = /<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/.exec(content)
  const text = match?.[1] ?? content
  // A mode's command agy put before the request (it runs plan mode as its own
  // `/plan`): the step itself says so ("/plan is a [Slash Command]"), whatever
  // mode the reading process was started in. Not the user's words.
  const command = modeCommands.find(
    (name) => text.startsWith(name + ' ') && content.includes(`${name} is a [Slash Command]`),
  )
  return command ? text.slice(command.length + 1) : text
}

/** A message one agy agent sent another, as the shared peer envelope. agy files
 *  it as a SYSTEM_MESSAGE step with its own header (live agy 1.6.1). */
export function peerDelivery(type: string, content: string): { from: string; text: string } | null {
  if (type !== 'SYSTEM_MESSAGE') return null
  const match =
    /<SYSTEM_MESSAGE>\n\[Message\] timestamp=\S+ sender=([\w-]+) priority=\S+ content=([\s\S]*?)\n?<\/SYSTEM_MESSAGE>/.exec(
      content,
    )
  return match ? { from: match[1]!, text: `<agent-message from="${match[1]!}">\n${match[2]!}\n</agent-message>` } : null
}

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** Tool call arguments: agy writes each value JSON-encoded ("\"ls\"", "5000",
 *  "true"); a value that is not valid JSON stays as written. */
export function toolArgs(args: unknown): Record<string, unknown> {
  if (!object(args)) return {}
  return Object.fromEntries(
    Object.entries(args).map(([key, value]) => {
      if (typeof value !== 'string') return [key, value]
      try {
        return [key, JSON.parse(value) as unknown]
      } catch {
        return [key, value]
      }
    }),
  )
}

/** A tool result's leading "Created At:" / "Completed At:" lines (GENERIC steps). */
export function withoutStepTimes(content: string): string {
  return content.replace(/^(?:(?:Created|Completed) At: [^\n]*\n)+/, '')
}

const KNOWN_EAGER_MCP_SERVERS: readonly string[] = ['bridge_interactive', 'bridge']

/** Normalize an agy tool call into canonical Bridge `tool_use` shape
 *  (`mcp__<server>__<tool>` + unwrapped input) matching Claude and Codex, so
 *  webview panels (Plan, Todos, Files, ShowWidget) and renderers work without
 *  engine-specific workarounds. Non-MCP native calls pass through as-is. */
export function canonicalAntigravityToolCall(
  call: unknown,
  knownServers: readonly string[] = KNOWN_EAGER_MCP_SERVERS,
): { name: string; input: Record<string, unknown> } | null {
  if (!object(call) || typeof call.name !== 'string') return null
  const args = toolArgs(call.args)
  if (call.name === 'call_mcp_tool' && typeof args.ToolName === 'string' && args.ToolName) {
    const server = typeof args.ServerName === 'string' && args.ServerName ? args.ServerName : 'mcp'
    const rawInput = args.Arguments
    const input: Record<string, unknown> = object(rawInput)
      ? rawInput
      : rawInput !== undefined && rawInput !== null
        ? { value: rawInput }
        : {}
    return { name: `mcp__${server}__${args.ToolName}`, input }
  }
  for (const server of knownServers) {
    const prefix = `mcp_${server}_`
    if (call.name.startsWith(prefix) && call.name.length > prefix.length) {
      return { name: `mcp__${server}__${call.name.slice(prefix.length)}`, input: args }
    }
  }
  return { name: call.name, input: args }
}

/** The Bridge's shared subagent card: the call the Agents panel and the chat's
 *  agent card read (`description`, `subagent_type`, `prompt`), Claude's Agent tool. */
export const SUBAGENT_CARD_TOOL = 'Agent'

/** One subagent agy's `invoke_subagent` launches. Its declared arguments are
 *  {Subagents: [{TypeName, Role, Prompt}]}, launched concurrently (jsonschema
 *  tags of the agy 1.5 binary). */
export interface AntigravitySubagent {
  typeName: string
  role: string
  prompt: string
}

/** CLI 1.5.30 sends a single agent directly. Older versions batch Subagents. */
export function antigravitySubagents(call: unknown): AntigravitySubagent[] | null {
  if (!object(call) || call.name !== 'invoke_subagent') return null
  const args = toolArgs(call.args)
  if ('Subagents' in args && 'TypeName' in args) return null
  const list = 'Subagents' in args ? args.Subagents : [args]
  if (!Array.isArray(list) || !list.length) return null
  const subagents: AntigravitySubagent[] = []
  for (const entry of list) {
    if (!object(entry) || typeof entry.TypeName !== 'string' || !entry.TypeName) return null
    subagents.push({
      typeName: entry.TypeName,
      role: typeof entry.Role === 'string' ? entry.Role : '',
      prompt: typeof entry.Prompt === 'string' ? entry.Prompt : '',
    })
  }
  return subagents
}

/** The canonical `tool_use` blocks of one agy tool call: a call launching
 *  subagents becomes one shared subagent card per subagent, as Claude shows
 *  each Agent call; any other call is canonicalAntigravityToolCall. */
export function canonicalAntigravityToolUses(call: unknown): Array<{ name: string; input: Record<string, unknown> }> {
  const subagents = antigravitySubagents(call)
  if (subagents)
    return subagents.map(({ typeName, role, prompt }) => ({
      name: SUBAGENT_CARD_TOOL,
      input: { description: role || typeName, subagent_type: typeName, prompt },
    }))
  const single = canonicalAntigravityToolCall(call)
  return single ? [single] : []
}

/** The Bridge tool an agy tool call names, unprefixed; undefined: not a Bridge
 *  tool. agy 1.5.20 calls an MCP tool either through `call_mcp_tool`
 *  {ServerName, ToolName, Arguments} or by the eager name `mcp_<server>_<tool>`
 *  (toolclassify.unwrapMcpToolCallVariants; there is no `mcp__` form). */
export function bridgeToolName(call: unknown, server: string): string | undefined {
  if (!object(call) || typeof call.name !== 'string') return undefined
  if (call.name === 'call_mcp_tool') {
    const args = toolArgs(call.args)
    return args.ServerName === server && typeof args.ToolName === 'string' ? args.ToolName : undefined
  }
  const prefix = `mcp_${server}_`
  return call.name.startsWith(prefix) && call.name.length > prefix.length ? call.name.slice(prefix.length) : undefined
}
