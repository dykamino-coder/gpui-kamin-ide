// Which gateway tools agy loads up front (mcp_config.json `tools.<name>.eager`),
// and whether agy really declared them to the model.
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
// So only the tools the client host declared, and Bridge's plan/skills tools,
// are loaded up front; every other gateway tool stays on demand: agy lists its
// name to the model, which reads its schema from <appDir>/mcp/bridge/<tool>.json
// and calls it with `call_mcp_tool` (both pass antigravity-tool-gate.ts).
import { GATEWAY_PLAN_TOOLS } from './plan-tool-definitions'
import { WORKSPACE_SKILLS_TOOL } from './host-declaration'
import { sessionToolCatalog, type CatalogSource } from './mcp-session-catalog'

const ALWAYS_LOADED = new Set([...GATEWAY_PLAN_TOOLS.map((tool) => tool.name), WORKSPACE_SKILLS_TOOL.name])

export interface AntigravityToolLoading {
  /** Loaded up front: declared to the model at the start of the turn. */
  eager: string[]
  /** Listed to the model by name and loaded on demand. */
  onDemand: string[]
}

export function antigravityToolLoading(source: CatalogSource): AntigravityToolLoading {
  const { tools, builtinTools } = sessionToolCatalog(source)
  const always = new Set([...builtinTools.map((tool) => tool.name), ...ALWAYS_LOADED])
  const eager: string[] = []
  const onDemand: string[] = []
  for (const tool of tools) (always.has(tool.name) ? eager : onDemand).push(tool.name)
  return { eager, onDemand }
}

/** The start of a tool's description as agy stores it with a declaration. */
function marker(description: string): string {
  return description.split('\n', 1)[0]!.slice(0, 40)
}

/**
 * Built-in tools agy did not declare to the model. agy 1.5.24 stores the
 * declarations of a conversation in `<appDir>/conversations/<id>.db` (+ `-wal`):
 * a declared tool's description is in it, a dropped one's is not (failing chat
 * 06.12: Write present, Read/Edit/Glob absent; probe: 37 kept fillers present,
 * 83 dropped absent). Undefined when the store shows no built-in at all, so an
 * unreadable or changed format never raises a false warning.
 */
export function undeclaredBuiltins(
  store: Buffer,
  builtins: readonly { name: string; description: string }[],
): string[] | undefined {
  const missing = builtins.filter((tool) => !store.includes(marker(tool.description))).map((tool) => tool.name)
  return missing.length === builtins.length ? undefined : missing
}
