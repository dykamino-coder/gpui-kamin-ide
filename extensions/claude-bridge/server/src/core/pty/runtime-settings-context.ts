/** How the standing rules name the engine's CLI and its server-side settings
 *  directory; each engine's value lives in its registry entry (engine/engines.ts). */
export interface EngineRuntimeText {
  readonly cli: string
  readonly settingsHome: string
  readonly discovery: string
  readonly nativeAgents: string
  readonly report: string
}

export const CLAUDE_RUNTIME_TEXT: EngineRuntimeText = {
  cli: 'Claude Code',
  settingsHome: '~/.claude',
  discovery: 'For deferred tools use `ToolSearch` with `select:<tool name>`.',
  nativeAgents: 'Agent, SendMessage',
  report: 'through the native `SendMessage` tool (`to: "team-lead"`)',
}

export const CODEX_RUNTIME_TEXT: EngineRuntimeText = {
  cli: 'Codex',
  settingsHome: '~/.codex',
  discovery:
    'In code mode, check ALL_TOOLS and call known tools in the same exec when possible. Otherwise use tool_search for deferred tools. Group related lookups.',
  nativeAgents: 'agent tools',
  report: 'to the parent through the available native agent channel',
}

export const ANTIGRAVITY_RUNTIME_TEXT: EngineRuntimeText = {
  cli: 'Antigravity CLI',
  settingsHome: '~/.gemini',
  discovery:
    'For on-demand tools read the schema listed by the bridge gateway with read_file, then use call_mcp_tool on that server.',
  nativeAgents: 'agent tools',
  report: 'to the parent via send_message',
}

// Модель может меняться после установки промпта; не фиксируем её имя в тексте.
// `place` — объявленное хостом место исполнения; без него текст прежний.
export function runtimeSettingsContext(place?: string, runtime: EngineRuntimeText = CLAUDE_RUNTIME_TEXT): string {
  const where = place
    ? `not ${place}. The \`${runtime.settingsHome}\` on ${place} is a different place and edits there reach this session only through Bridge synchronization.`
    : `not the user's machine. The user's local \`${runtime.settingsHome}\` is a different place and local edits reach this session only through Bridge synchronization.`
  return `## ${runtime.cli} runtime
\`/model\`, \`/status\` and the settings paths the CLI mentions belong to the server container, ${where} Take the active model from \`/status\` or response metadata; if neither is available, say it is unverified.`
}
