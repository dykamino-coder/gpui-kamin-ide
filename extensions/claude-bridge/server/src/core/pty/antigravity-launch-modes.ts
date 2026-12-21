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

/** Validate the PTY options before repairing a journal or starting the CLI. */
export function interactiveModeFlags(mode: string | undefined, extra: readonly string[]): readonly string[] {
  if (mode && !Object.hasOwn(AGY_MODE_FLAGS, mode))
    throw new Error(`Unsupported Antigravity permission mode: ${mode.slice(0, 32)}`)
  const modeFlags = AGY_MODE_FLAGS[mode ?? 'default'] ?? []
  if (extra.some((arg) => /^-{1,2}(?:server|no-server|hub|hub-port)(?:=|$)/.test(arg)))
    throw new Error('The session owns its Antigravity server mode.')
  if (extra.some((arg) => /^-{1,2}(?:input-format|output-format|print|prompt|p)(?:=|$)/.test(arg)))
    throw new Error('Antigravity chat requires interactive terminal input and output.')
  if (mode && extra.some((arg) => /^--(mode|dangerously-skip-permissions)(=|$)/.test(arg)))
    throw new Error('Conflicting launch flags for the selected Antigravity permission mode.')
  if (extra.some((arg) => /^--log-file(?:=|$)/.test(arg))) throw new Error('The session owns its Antigravity log file.')
  return modeFlags
}
