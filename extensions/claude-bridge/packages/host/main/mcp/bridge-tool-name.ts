/** How the engines name a Bridge tool: Claude, ChatGPT by the server that serves the tool, Antigravity. */
const PREFIXES = [
  'mcp__user-tools__',
  'mcp__bridge__',
  'mcp__bridge_more__',
  'mcp__bridge_interactive__',
  'mcp_bridge_',
] as const

/** `mcp__bridge__Read` → `Read`. A rule of the person holds whichever engine's name it uses. */
export function bareToolName(name: string): string {
  return name.slice(PREFIXES.find((prefix) => name.startsWith(prefix))?.length ?? 0)
}

/** Every name an engine may give the tool, for a rule that is a pattern. */
export function engineToolNames(tool: string): string[] {
  return PREFIXES.map((prefix) => prefix + tool)
}
