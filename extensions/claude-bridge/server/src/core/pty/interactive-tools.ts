import { CLIENT_TOOLS } from '@kamin/bridge-contracts/client-tools'

// Codex routes tools without a gateway deadline to its interactive server.
export const INTERACTIVE_TOOLS: ReadonlySet<string> = new Set(
  Object.entries(CLIENT_TOOLS)
    .filter(([, tool]) => tool.timeoutMs === null)
    .map(([name]) => name),
)
