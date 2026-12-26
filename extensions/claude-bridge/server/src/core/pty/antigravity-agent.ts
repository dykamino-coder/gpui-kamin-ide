// What an Antigravity subagent makes of a configured agent's frontmatter. The
// conversion (antigravity-user-config.ts) and the Compatibility view
// (sync/plugin-compatibility.ts) both ask here, so the view cannot promise a
// field or a tool limit the subagent does not get.
import { CLAUDE_AGENT_FIELDS } from '../codex/agent-roles'
import { agentPatternNotes, agentToolNames, type ToolLimit } from '../engine/agent-tool-names'
import { engineDescriptor } from '../engine/engines'

const REASONS: Record<string, string> = {
  permissionMode: "a child keeps its chat's permission mode",
  mcpServers: 'an Antigravity subagent gets the Bridge tools only',
}
const NOT_PASSED = 'Bridge does not pass it to an Antigravity subagent'

/** Throws when the tool limit cannot be read, so such an agent is not offered. */
export function antigravityAgentReport(meta: Record<string, unknown>): { limit?: ToolLimit; notCarried: string[] } {
  const namings = [engineDescriptor('claude').mcpTool, engineDescriptor('antigravity').mcpTool]
  const named = agentToolNames(meta.tools, 'tools', namings)
  const allow = named?.includes('*') ? undefined : named
  const deny = agentToolNames(meta.disallowedTools, 'disallowedTools', namings) ?? []
  return {
    ...(allow || deny.length ? { limit: { ...(allow ? { allow } : {}), deny } } : {}),
    notCarried: [
      ...CLAUDE_AGENT_FIELDS.filter((key) => meta[key] !== undefined && meta[key] !== null)
        .filter((key) => key !== 'model' || String(meta.model).trim() !== 'inherit')
        .map((key) => `${key} (${REASONS[key] ?? NOT_PASSED})`),
      ...agentPatternNotes(meta),
    ],
  }
}

/** The Bridge tools this agent's subagent is given, out of the chat's own. */
export function antigravityAgentTools(meta: Record<string, unknown>, available: string[]): string[] {
  const { limit } = antigravityAgentReport(meta)
  return (limit?.allow ?? available).filter((tool) => !limit?.deny.includes(tool))
}
