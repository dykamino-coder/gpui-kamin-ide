export type McpResult = { isError?: boolean; content: Array<{ type: string; text?: string; data?: string; mimeType?: string }> }
type TextResult = { isError?: boolean; content: Array<{ type: string; text: string }> }

export function textResult(text: string): TextResult {
  return { content: [{ type: 'text', text }] }
}

// Every failure carries both machine-readable status and the original reason.
export function errorResult(message: string): TextResult {
  return { isError: true, content: [{ type: 'text', text: message.startsWith('Error:') ? message : `Error: ${message}` }] }
}

/** Preserve provider content and metadata, including structured errors.
 * Older connectors can also return a scalar or a plain JSON object. */
export function externalToolResult(value: unknown): McpResult {
  if (value === undefined) return errorResult('MCP server returned no result')
  if (value && typeof value === 'object' && 'content' in value && Array.isArray(value.content)) {
    return value as McpResult
  }
  const result = textResult(typeof value === 'string' ? value : JSON.stringify(value))
  if (value && typeof value === 'object' && 'isError' in value && value.isError === true) result.isError = true
  return result
}
