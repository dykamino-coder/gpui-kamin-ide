// One tool call as every engine's hooks and Bridge's MCP gateway name it: the
// tool and its arguments. Claude's PermissionRequest and the gateway carry no
// common call id, and two calls alike in both match the same hooks.
import { BRIDGE_TOOL_PREFIX } from './tool-names'

/** A Bridge tool's own name, without the prefix the CLI adds. */
export const bareTool = (tool: string) =>
  tool.startsWith(BRIDGE_TOOL_PREFIX) ? tool.slice(BRIDGE_TOOL_PREFIX.length) : tool

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
      .join(',')}}`
  return JSON.stringify(value) ?? 'null'
}

export const callKey = (tool: string, input: unknown) => `${bareTool(tool)}\0${canonical(input ?? {})}`
