// The tools a session's MCP gateway offers: built-in tools the client host can
// execute, the workspace skills tool, server-side project session tools and the
// client's external tools. tools/list and engine permission hooks read this one
// list, so an engine never denies a tool the gateway itself advertised.

import type { PtySession } from '../types/pty'
import { MCP_TOOLS } from './mcp-tools-defs'
import { hasWorkspaceSkills, mcpToolsFor, WORKSPACE_SKILLS_TOOL } from './host-declaration'
import { PROJECT_SESSION_TOOLS, projectSessionToolsEnabled } from '../project-sessions/tools'
import { engineDriver } from './engine-drivers'
import { engineOrLegacy } from '../engine/engines'
import { GATEWAY_PLAN_TOOLS } from './plan-tool-definitions'

/** What the catalog reads of a session; a driver can ask before the session
 *  exists, from its launch config. */
export type CatalogSource = Pick<PtySession, 'registeredTools' | 'host' | 'engine'>

export function sessionToolCatalog(session: CatalogSource) {
  const serverTools = [
    ...(projectSessionToolsEnabled() ? PROJECT_SESSION_TOOLS : []),
    ...(engineDriver(engineOrLegacy(session.engine)).planModeGateway ? GATEWAY_PLAN_TOOLS : []),
  ]
  const builtinNames = new Set<string>([...MCP_TOOLS, ...serverTools, WORKSPACE_SKILLS_TOOL].map((t) => t.name))
  const externalTools = session.registeredTools
    .filter((t) => !builtinNames.has(t.name))
    .map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }))
  // Built-in tools are the ones the client host declared it can execute
  // (INC-2026-0097); a session without a declaration gets the full list.
  const builtinTools = mcpToolsFor(session.host)
  const skillTools = hasWorkspaceSkills(session.engine, session.host) ? [WORKSPACE_SKILLS_TOOL] : []
  return { builtinTools, externalTools, tools: [...builtinTools, ...skillTools, ...serverTools, ...externalTools] }
}

/** Whether the gateway offers `name` (unprefixed) to this session. */
export function sessionOffersTool(session: PtySession, name: string): boolean {
  return sessionToolCatalog(session).tools.some((tool) => tool.name === name)
}

/** A catalog tool as tools/list announces it. The read-only mark stays a
 *  property of the gateway (sessionToolReadOnly): announced, it would change
 *  how Claude and Codex schedule and approve these tools. */
export function advertisedTool<T extends object>(tool: T): T {
  const { annotations, ...rest } = tool as T & { annotations?: Record<string, unknown> }
  if (!annotations) return tool
  const { readOnlyHint: _internal, ...kept } = annotations
  return (Object.keys(kept).length ? { ...rest, annotations: kept } : rest) as T
}

/** Whether the gateway's tool `name` only reads (its `readOnlyHint` mark,
 *  kept inside the gateway). A tool without the mark, such as an external
 *  tool, is treated as one that changes something. */
export function sessionToolReadOnly(session: PtySession, name: string): boolean {
  const tool = sessionToolCatalog(session).tools.find((t) => t.name === name) as
    { annotations?: { readOnlyHint?: boolean } } | undefined
  return tool?.annotations?.readOnlyHint === true
}
