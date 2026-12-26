/** How the standing rules name the engine's CLI and its server-side settings
 *  directory; each engine's value lives in its registry entry (engine/engines.ts). */
export interface EngineRuntimeText {
  readonly cli: string
  readonly settingsHome: string
  readonly discovery: (available: (tool: string) => boolean) => string
  readonly nativeAgents: string
  readonly report: string
  /** The gateway's question tool as this engine names it; the native one is off. */
  readonly ask: string
}

export const CLAUDE_RUNTIME_TEXT: EngineRuntimeText = {
  cli: 'Claude Code',
  settingsHome: '~/.claude',
  discovery: () => 'For deferred tools use `ToolSearch` with `select:<tool name>`.',
  nativeAgents: 'Agent, SendMessage',
  report: 'through the native `SendMessage` tool (`to: "team-lead"`)',
  ask: '`mcp__user-tools__AskUserQuestion`',
}

// sessionInstructions translates these names to each tool's actual server.
export const CODEX_DIRECT_CALLS = [
  ['Read', '{file_path}'],
  ['Glob', '{pattern}'],
  ['Grep', '{pattern, glob, output_mode:"content"}'],
  ['TodoList', '{}'],
] as const

// Every ALL_TOOLS entry a filter matches is printed with its full declaration:
// a filter on description words returned 19 tools (34 KB) on the stand.
export const CODEX_RUNTIME_TEXT: EngineRuntimeText = {
  cli: 'Codex',
  settingsHome: '~/.codex',
  discovery(available) {
    const examples = CODEX_DIRECT_CALLS.filter(([name]) => available(name)).map(
      ([name, args]) => `\`tools.mcp__user-tools__${name}(${args})\``,
    )
    const direct = examples.length
      ? `In code mode call known tools directly in the first exec with text(await ...). Examples include ${examples.join(', ')}. `
      : ''
    return (
      `${direct}Match exact names, never description words. For unknown signatures, check ALL_TOOLS. ` +
      'Connectors may use bare names. Before reporting a missing connector or starting login, check ALL_TOOLS.map(t => t.name) for operations such as get_commit or list_pull_requests. ' +
      'Verify the provider in the exact tool definition before calling a shared name like create_branch. Outside code mode use tool_search for deferred tools.'
    )
  },
  nativeAgents: 'agent tools',
  report: 'to the parent through the available native agent channel',
  ask: '`mcp__bridge_interactive__AskUserQuestion`',
}

export const ANTIGRAVITY_RUNTIME_TEXT: EngineRuntimeText = {
  cli: 'Antigravity CLI',
  settingsHome: '~/.gemini',
  discovery: () =>
    'For on-demand tools read the schema listed by the bridge gateway with read_file, then use call_mcp_tool on that server.',
  nativeAgents: 'agent tools',
  report: 'to the parent via send_message',
  ask: '`mcp_bridge_AskUserQuestion`',
}

// The model can change after the prompt is set, so its name is not in the text.
// `place`: where the host says things run; without it the text is the former one.
export function runtimeSettingsContext(place?: string, runtime: EngineRuntimeText = CLAUDE_RUNTIME_TEXT): string {
  const where = place
    ? `not ${place}. The \`${runtime.settingsHome}\` on ${place} is a different place and edits there reach this session only through Bridge synchronization.`
    : `not the user's machine. The user's local \`${runtime.settingsHome}\` is a different place and local edits reach this session only through Bridge synchronization.`
  return `## ${runtime.cli} runtime
\`/model\`, \`/status\` and the settings paths the CLI mentions belong to the server container, ${where} Take the active model from \`/status\` or response metadata; if neither is available, say it is unverified.`
}
