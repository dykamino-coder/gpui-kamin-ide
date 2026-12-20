import { schemaMismatch } from './json-schema-check'

export type McpResult = { isError?: boolean; content: Array<{ type: string; text?: string; data?: string; mimeType?: string }> }
type TextResult = { isError?: boolean; content: Array<{ type: string; text: string }> }

export function textResult(text: string): TextResult {
  return { content: [{ type: 'text', text }] }
}

// Every failure carries both machine-readable status and the original reason.
export function errorResult(message: string): TextResult {
  return { isError: true, content: [{ type: 'text', text: message.startsWith('Error:') ? message : `Error: ${message}` }] }
}

/** Why a successful result breaks the tool's declared output schema: the
 * client checks `structuredContent` against `outputSchema` (MCP 2025-06-18+). */
function outputMismatch(value: Record<string, unknown>, tool?: { name: string; outputSchema?: unknown }): string | undefined {
  if (!tool || tool.outputSchema === undefined || value.isError === true) return undefined
  if (value.structuredContent === undefined) return `MCP tool "${tool.name}" declares an output schema but returned no structured content`
  const failed = schemaMismatch(tool.outputSchema, value.structuredContent)
  return failed && `MCP tool "${tool.name}" returned structured content that breaks its output schema: ${failed}`
}

/** Preserve provider content and metadata, including structured errors.
 * Older connectors can also return a scalar or a plain JSON object. */
export function externalToolResult(value: unknown, tool?: { name: string; outputSchema?: unknown }): McpResult {
  if (value === undefined) return errorResult('MCP server returned no result')
  if (value && typeof value === 'object' && 'content' in value && Array.isArray(value.content)) {
    const mismatch = outputMismatch(value as Record<string, unknown>, tool)
    return mismatch ? errorResult(mismatch) : value as McpResult
  }
  const result = textResult(typeof value === 'string' ? value : JSON.stringify(value))
  if (value && typeof value === 'object' && 'isError' in value && value.isError === true) result.isError = true
  return result
}
