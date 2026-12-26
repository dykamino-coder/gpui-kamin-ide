// The tools a session's MCP gateway offers: built-in tools the client host can
// execute, the workspace skills tool, server-side project session tools and the
// client's external tools. tools/list and engine permission hooks read this one
// list, so an engine never denies a tool the gateway itself advertised.

import { clientTool, isCatalogRelay } from '@kamin/bridge-contracts/client-tools'
import type { PtySession } from '../types/pty'
import { MCP_TOOLS } from '@kamin/bridge-contracts/mcp-tools'
import { hasWorkspaceSkills, hostHasTool, mcpToolsFor, WORKSPACE_SKILLS_TOOL } from './host-declaration'
import { PROJECT_SESSION_TOOLS, isProjectSessionTool, projectSessionToolsEnabled } from '../project-sessions/tools'
import { engineDriver } from './engine-drivers'
import { engineOrLegacy } from '../engine/engines'
import { GATEWAY_PLAN_TOOLS } from '@kamin/bridge-contracts/mcp-tools-plan'

/** What the catalog reads of a session; a driver can ask before the session
 *  exists, from its launch config. */
export type CatalogSource = Pick<PtySession, 'registeredTools' | 'host' | 'engine'>

function serverToolsFor(session: CatalogSource) {
  return [
    ...(projectSessionToolsEnabled() ? PROJECT_SESSION_TOOLS : []),
    ...(engineDriver(engineOrLegacy(session.engine)).planModeGateway ? GATEWAY_PLAN_TOOLS : []),
  ]
}

// External registrations cannot shadow a client handler or a private relay,
// even when the current engine or client does not advertise that handler.
function externalName(name: string): boolean {
  return (
    typeof name === 'string' &&
    !!name.trim() &&
    !clientTool(name) &&
    !isCatalogRelay(name) &&
    !isProjectSessionTool(name)
  )
}

/** Registered tools the gateway will not offer, each with the reason (PP-3 registration stage). */
export function refusedExternalTools(tools: readonly { name: string }[]): { name: string; reason: string }[] {
  const seen = new Set<string>()
  return tools.flatMap(({ name }) => {
    if (typeof name !== 'string' || !name.trim()) return [{ name: String(name), reason: 'it has no name' }]
    if (!externalName(name)) return [{ name, reason: 'its name is taken by a Bridge tool' }]
    if (seen.has(name)) return [{ name, reason: 'another server registered the same name first' }]
    seen.add(name)
    return []
  })
}

export function sessionToolCatalog(session: CatalogSource) {
  const serverTools = serverToolsFor(session)
  const seen = new Set<string>()
  const externalTools = session.registeredTools
    .filter(({ name }) => {
      if (!externalName(name) || seen.has(name)) return false
      seen.add(name)
      return true
    })
    .map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))
  // Built-in tools are the ones the client host declared it can execute
  // (INC-2026-0097); a session without a declaration gets the full list.
  const builtinTools = mcpToolsFor(session.host)
  const skillTools = hasWorkspaceSkills(session.engine, session.host) ? [WORKSPACE_SKILLS_TOOL] : []
  const adapt = engineDriver(engineOrLegacy(session.engine)).toolInputSchema
  const own = [...builtinTools, ...skillTools, ...serverTools]
  const tools = adapt ? own.map((tool) => ({ ...tool, inputSchema: adapt(tool.name, tool.inputSchema) })) : own
  return { builtinTools, externalTools, tools: [...tools, ...externalTools] }
}

const builtins = new Map<string, (typeof MCP_TOOLS)[number]>(MCP_TOOLS.map((tool) => [tool.name, tool]))

/** The permission gate needs only membership and the internal hint. Do not
 * render descriptions or schemas here. Registrations and host capabilities
 * can change on resume, so only the static definitions are indexed. */
export function sessionToolAccess(session: CatalogSource, name: string): 'read' | 'write' | undefined {
  const builtin = builtins.get(name)
  if (builtin && !hostHasTool(session.host, name)) return undefined
  if (name === WORKSPACE_SKILLS_TOOL.name) return hasWorkspaceSkills(session.engine, session.host) ? 'read' : undefined
  const tool = builtin ?? serverToolsFor(session).find((entry) => entry.name === name)
  if (tool) return 'annotations' in tool && tool.annotations?.readOnlyHint === true ? 'read' : 'write'
  // The gateway never trusts external read-only claims.
  return externalName(name) && session.registeredTools.some((entry) => entry.name === name) ? 'write' : undefined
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
  return sessionToolAccess(session, name) === 'read'
}
