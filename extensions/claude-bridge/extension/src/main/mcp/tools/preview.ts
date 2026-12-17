// Workspace preview tools share normal MCP dispatch; no page owns their state.
import { commands } from 'vscode'
import { textResult } from '@kamin/bridge-host/main/mcp/tool-result'
import type { McpResult } from '../tool-registry'

async function run(operation: string, input: unknown): Promise<McpResult> {
  const result = await commands.executeCommand(`kaminBridge.preview.${operation}`, input)
  return textResult(JSON.stringify(result ?? { mounted: false }))
}

export const previewMount = (input: Record<string, unknown>) => run('mount', input)
export const previewUpdate = (input: Record<string, unknown>) => run('update', input.props)
export const previewUnmount = (): Promise<McpResult> => run('unmount', undefined)
