// Keep both the sidebar count and the guide tied to the host contract.
import { CLIENT_TOOLS, type ClientToolName } from '@kamin/bridge-contracts/client-tools'

export const BUILTIN_TOOLS = Object.keys(CLIENT_TOOLS) as ClientToolName[]

/** Accept the qualified name copied from a chat as well as the short name. */
export function toolQuery(value: string): string {
  return value.trim().toLowerCase().replace(/^mcp__[^:]+__|^mcp_bridge_/, '')
}
