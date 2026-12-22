import type { AgentToolOutput, AgentToolRef } from '@kamin/bridge-contracts/agent-events'

const PREVIEW_CHARS = 400

/** Engine text never drives the terminal: control bytes (ESC, OSC titles,
 *  BEL, CR) are dropped, only newlines and tabs stay. */
export function plainText(text: string): string {
  return text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')
}

export function preview(text: string, limit = PREVIEW_CHARS): string {
  const flat = plainText(text).trim()
  return flat.length > limit ? `${flat.slice(0, limit)}… (${flat.length} chars)` : flat
}

export function toolName(tool: AgentToolRef): string {
  return plainText(tool.server ? `${tool.server}.${tool.name}` : tool.name)
}

export function inputPreview(input: unknown): string {
  if (input && typeof input === 'object') {
    const args = input as Record<string, unknown>
    for (const key of ['description', 'file_path', 'path', 'command']) {
      const value = args[key]
      if (typeof value === 'string' && value.trim()) return preview(value, 200)
    }
  }
  return preview(JSON.stringify(input ?? {}), 200)
}

export function outputText(output: AgentToolOutput[]): string {
  return output
    .map((o) => (o.type === 'text' ? o.text : o.type === 'image' ? '[image]' : JSON.stringify(o.value)))
    .join('\n')
}
