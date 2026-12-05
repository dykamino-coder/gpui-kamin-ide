// Which gateway tools agy loads up front (mcp_config.json `tools.<name>.eager`).
//
// agy fits every up-front tool declaration into one customization token budget
// shared with skills, workflows and subagents, and when the declarations do not
// fit it keeps the smallest ones and drops the rest without a message: neither
// `eager` nor the tools/list mark `_meta["antigravity/alwaysLoad"]` exempts a
// tool (agy 1.5.24, probes in a clean workspace, 06.12). A dropped up-front tool
// is not offered on demand either. With a client that brings many external MCP
// tools the large built-in ones (Read, Edit, Glob, Grep, Bash, PowerShell) were
// the ones dropped, and the chat could not touch a file.
//
// So the tools the client host declared, and Bridge's own plan/skills tools, are
// always loaded up front; the other tools are loaded up front only within a
// bounded share of declaration bytes, in catalog order. The rest stay on demand:
// agy lists their names to the model, which reads their schema from
// <appDir>/mcp/bridge/<tool>.json and calls them with `call_mcp_tool` (both pass
// the Bridge tool gate), so none of them disappears.
import { GATEWAY_PLAN_TOOLS } from './plan-mode-gateway'
import { WORKSPACE_SKILLS_TOOL } from './host-declaration'
import { sessionToolCatalog, type CatalogSource } from './mcp-session-catalog'

/** Declaration bytes (JSON of name, description and input schema) of the tools
 *  loaded up front besides the always-loaded ones. The built-in set is about
 *  23 KB; agy kept 44 KB of declarations in a chat with the owner's subagents
 *  and skills, so built-ins plus this share stay inside agy's budget. */
export const AGY_EAGER_EXTRA_BYTES = 16 * 1024

const ALWAYS_LOADED = new Set([...GATEWAY_PLAN_TOOLS.map((tool) => tool.name), WORKSPACE_SKILLS_TOOL.name])

export interface AntigravityToolLoading {
  /** Loaded up front: declared to the model at the start of the turn. */
  eager: string[]
  /** Listed to the model by name and loaded on demand. */
  onDemand: string[]
}

export function declarationBytes(tool: { name: string; description?: string; inputSchema?: unknown }): number {
  return Buffer.byteLength(
    JSON.stringify({ name: tool.name, description: tool.description ?? '', inputSchema: tool.inputSchema ?? {} }),
  )
}

export function antigravityToolLoading(
  source: CatalogSource,
  extraBytes = AGY_EAGER_EXTRA_BYTES,
): AntigravityToolLoading {
  const { tools, builtinTools } = sessionToolCatalog(source)
  const always = new Set([...builtinTools.map((tool) => tool.name), ...ALWAYS_LOADED])
  const eager: string[] = []
  const onDemand: string[] = []
  let left = extraBytes
  for (const tool of tools) {
    if (always.has(tool.name)) {
      eager.push(tool.name)
      continue
    }
    const size = declarationBytes(tool)
    if (size <= left) {
      left -= size
      eager.push(tool.name)
    } else onDemand.push(tool.name)
  }
  return { eager, onDemand }
}
