export type McpResult = { isError?: boolean; content: Array<{ type: string; text?: string; data?: string; mimeType?: string }> }
type TextResult = { isError?: boolean; content: Array<{ type: string; text: string }> }

export function textResult(text: string): TextResult {
  return { content: [{ type: 'text', text }] }
}

// Every failure carries both machine-readable status and the original reason.
export function errorResult(message: string): TextResult {
  return { isError: true, content: [{ type: 'text', text: message.startsWith('Error:') ? message : `Error: ${message}` }] }
}
