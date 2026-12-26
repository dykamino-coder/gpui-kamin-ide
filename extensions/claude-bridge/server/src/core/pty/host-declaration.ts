// What the client host declared about itself at session create/resume (INC-2026-0097).
// The server keeps tool schemas and wording; which built-in tools exist, the
// host platform and the name of the place where they run come from the host.
// A session without a declaration (older clients) keeps the full list and the
// legacy texts.
import { readHookOperations } from '@kamin/bridge-contracts/hook-operations'
import { unavailableClientTool } from '@kamin/bridge-contracts/client-tools'
import type { HostDeclaration } from '../types/pty'
import { MCP_TOOLS, POWERSHELL_GUIDANCE, READ_ONLY, readToolDescription } from '@kamin/bridge-contracts/mcp-tools'
import { WORKSPACE_SKILLS_NAME } from './session-tool-guidance'
import { engineDescriptor, isAgentEngineId } from '../engine/engines'

export type { HostDeclaration }

type McpTool = (typeof MCP_TOOLS)[number]

/** Authenticated, synchronized components are served by Bridge, not the host. */
export const WORKSPACE_SKILLS_TOOL = {
  name: WORKSPACE_SKILLS_NAME,
  description:
    'List synchronized user, project and enabled plugin text skills. Use Read on the exact returned bridge-component:// file_path for instructions and resources; these are Bridge-owned copies, not client filesystem paths.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: READ_ONLY,
}

export function hasWorkspaceSkills(engine?: string, host?: HostDeclaration): boolean {
  return (
    isAgentEngineId(engine) && engineDescriptor(engine).userComponents === 'bridge-text' && hostHasTool(host, 'Read')
  )
}

const PLATFORM_LABELS: Record<string, string> = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }
const SHELL_TOOLS = ['Bash', 'PowerShell']
const DEFAULT_PLACE = 'the client host'

function phrase(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  return value
    .replace(/[\u0000-\u001f\u007f`]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim()
}

/** Wire value → declaration; anything that is not a declaration is "no declaration". */
export function normalizeHostDeclaration(raw: unknown): HostDeclaration | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const input = raw as Record<string, unknown>
  if (!Array.isArray(input.tools)) return undefined
  const declared = new Set(input.tools.filter((name): name is string => typeof name === 'string'))
  const platform = phrase(input.platform, 32)
  return {
    tools: [...MCP_TOOLS.map((tool) => tool.name), WORKSPACE_SKILLS_TOOL.name].filter((name) => declared.has(name)),
    platform: /^[A-Za-z0-9_.-]+$/.test(platform) ? platform : 'unknown',
    place: phrase(input.place, 80) || DEFAULT_PLACE,
    ...(input.taskCreationProtocol === 1 ? { taskCreationProtocol: 1 } : {}),
    ...(input.taskCompletionProtocol === 1 ? { taskCompletionProtocol: 1 } : {}),
    ...(Array.isArray(input.hookOperations) ? { hookOperations: readHookOperations(input.hookOperations) } : {}),
    ...(typeof input.home === 'string' && input.home ? { home: input.home } : {}),
  }
}

export function sameHostDeclaration(a?: HostDeclaration, b?: HostDeclaration): boolean {
  if (!a || !b) return a === b
  return (
    a.taskCreationProtocol === b.taskCreationProtocol &&
    a.taskCompletionProtocol === b.taskCompletionProtocol &&
    a.hookOperations?.join('\n') === b.hookOperations?.join('\n') &&
    a.platform === b.platform &&
    a.place === b.place &&
    a.tools.join('\n') === b.tools.join('\n')
  )
}

export function hostPlatformLabel(host: HostDeclaration): string {
  return Object.hasOwn(PLATFORM_LABELS, host.platform) ? (PLATFORM_LABELS[host.platform] ?? '') : ''
}

/** "the workspace host (Linux)"; the bare place when the platform is unknown. */
export function hostPlace(host: HostDeclaration): string {
  const label = hostPlatformLabel(host)
  return label ? `${host.place} (${label})` : host.place
}

/** Shell tools of the session: both for an undeclared host, the declared ones otherwise. */
export function hostShells(host?: HostDeclaration): string[] {
  return host ? SHELL_TOOLS.filter((name) => host.tools.includes(name)) : SHELL_TOOLS
}

export function hostHasTool(host: HostDeclaration | undefined, name: string): boolean {
  return !host || host.tools.includes(name)
}

/** A built-in tool the declared host cannot execute; never true without a declaration. */
export function isUndeclaredBuiltin(host: HostDeclaration | undefined, name: string): boolean {
  return !!unavailableClientTool(name, host?.tools)
}

export function undeclaredToolMessage(host: HostDeclaration, name: string): string {
  return `Tool ${name} is not available in this session: ${hostPlace(host)} did not declare it. Use one of the tools listed for this session.`
}

// Parameter schemas are host-independent. Only localize the tool summaries.
function describe(tool: McpTool, host: HostDeclaration, shells: string[]): string {
  const text = tool.description
  switch (tool.name) {
    case 'Read':
      return readToolDescription(host.place)
    case 'WebFetch':
      return text.replace("on the user's machine", () => `on ${host.place}`)
    case 'PowerShell':
      return host.platform === 'win32'
        ? text.replace("on the user's Windows host", () => `on ${hostPlace(host)}`)
        : `Run PowerShell 7+ on ${hostPlace(host)}. This host is not Windows. Registry, COM and Win32 are unavailable.\n${POWERSHELL_GUIDANCE}`
    case 'BashOutput':
    case 'KillShell':
      return text.replace('Bash/PowerShell', shells.join('/') || 'client')
    default:
      return text
  }
}

export function mcpToolsFor(host?: HostDeclaration): readonly McpTool[] {
  if (!host) return MCP_TOOLS
  const shells = hostShells(host)
  return MCP_TOOLS.filter((tool) => host.tools.includes(tool.name)).map((tool) => {
    const description = describe(tool, host, shells)
    return description === tool.description ? tool : ({ ...tool, description } as McpTool)
  })
}
