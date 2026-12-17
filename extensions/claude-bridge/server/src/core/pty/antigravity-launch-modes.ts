/** The chat's permission modes and agy's launch flags for them (`agy --help`,
 *  1.5.20: `--mode accept-edits|auto|plan`). agy's own tools are denied, so
 *  its only tools are the Bridge gateway's and the mode is what the gateway's
 *  PreToolUse gate does with them: `plan` runs only read-only tools (their
 *  MCP readOnlyHint), `default` passes every tool to the client's permission
 *  policy. The registry tells the client to apply the confirmed mode to that
 *  policy too: accept-edits permits edits but still asks for other tools. */
export const AGY_MODE_FLAGS: Readonly<Record<string, readonly string[]>> = {
  default: [],
  acceptEdits: ['--mode', 'accept-edits'],
  auto: ['--mode', 'auto'],
  plan: ['--mode', 'plan'],
}
/** What the gateway tells agy when plan mode refuses a tool. */
export const AGY_PLAN_REFUSAL =
  'Plan mode: only read-only tools run. Describe the change as a plan instead; the user switches the mode to apply it.'
export const AGY_PERMISSION_MODES: readonly string[] = Object.keys(AGY_MODE_FLAGS)
/** agy runs a mode as its own slash command: under `--mode plan` it records
 *  each request as "/plan <text>" (the request's metadata names "/plan" a
 *  Slash Command; live 1.5.21, 02.12). The chat shows the user's own text:
 *  the projection drops a mode command the step itself marks as one. */
export const AGY_MODE_COMMANDS: readonly string[] = ['/plan']
