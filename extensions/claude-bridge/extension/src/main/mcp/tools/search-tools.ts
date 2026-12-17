import { getRegisteredTools, type McpResult, type ToolContext } from '../tool-registry'
import { errorResult, textResult } from '@kamin/bridge-host/main/mcp/tool-result'

/** Local keyword lookup. Native CLI discovery has its own protocol. */
export async function toolSearch(input: Record<string, unknown>, context?: ToolContext): Promise<McpResult> {
  const { query: raw = '', max_results: limit = 5 } = input
  if (typeof raw !== 'string') return errorResult('query must be a string')
  if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1) {
    return errorResult('max_results must be a positive integer')
  }

  const query = raw.trim().toLowerCase()
  const available = context?.availableTools
  const tools = getRegisteredTools().filter(name => !available || available.includes(name))
  if (!query) return textResult(`Available tools (${tools.length}):\n${tools.join(', ')}`)

  const matches = tools.filter(name => name.toLowerCase().includes(query)).slice(0, limit)
  if (!matches.length) return textResult(`No tools found matching "${query}". Available tools: ${tools.join(', ')}`)
  return textResult(`Tools matching "${query}" (${matches.length}):\n${matches.join('\n')}`)
}
