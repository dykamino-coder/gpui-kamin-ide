// How an engine's model names Bridge's gateway tools. Claude and Antigravity
// reach the gateway as one MCP server, so one prefix names every tool; Codex
// reaches it as several servers and a tool's name depends on the one that
// serves it (codex/bridge-servers.ts).

export interface McpToolNaming {
  /** The engine's name of gateway tool `tool`. */
  name(tool: string): string
  /** The gateway tool a name this engine recorded calls; undefined for any other tool. */
  tool(name: string): string | undefined
  /** The server name the engine knows the gateway by (as in a request's server). */
  readonly server: string
  /** How prose names all gateway tools at once. */
  readonly family: string
  /** A Bridge text written for Claude (`mcp__user-tools__Read`), each tool by its name here. */
  fromClaude(text: string): string
}

export function mcpToolNaming(naming: Omit<McpToolNaming, 'fromClaude'>): McpToolNaming {
  const rename = (_: string, tool: string) => (tool ? naming.name(tool) : naming.family)
  return { ...naming, fromClaude: (text) => text.replace(/mcp__user-tools__(\w*)/g, rename) }
}

export function prefixNaming(prefix: string, server: string): McpToolNaming {
  return mcpToolNaming({
    name: (tool) => prefix + tool,
    tool: (name) => (name.startsWith(prefix) && name.length > prefix.length ? name.slice(prefix.length) : undefined),
    server,
    family: prefix,
  })
}
