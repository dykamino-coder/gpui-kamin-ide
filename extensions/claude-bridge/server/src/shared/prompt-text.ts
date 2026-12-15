// The Claude CLI can store pasted input inside a wrapper:
//   <pasted_content id="9459">\n…text…\n</pasted_content id="9459">
// The wrapper is the CLI's record of how the text arrived, not part of what the
// user wrote. The chat and the queue matcher compare and show the text alone.
// Shared by the CLI receipt tracker, webview and browser workspace host.

const WRAPPED = /<pasted_content id="([^"]*)">\n?([\s\S]*?)\n?<\/pasted_content id="\1">/g

export function withoutPasteWrapper(text: string): string {
  if (!text.includes('<pasted_content')) return text
  const unwrapped = text.replace(WRAPPED, (_all, _id: string, inner: string) => inner)
  return unwrapped === text ? text : unwrapped.trim()
}

// Compare the whole prompt. A preview or common prefix is not a receipt.
export function normalizePrompt(text: string): string {
  return withoutPasteWrapper(text).replace(/\s+/g, ' ').trim()
}

export interface TranscriptScope {
  isMeta?: boolean
  isSidechain?: boolean
  agentId?: string
  subagentId?: string
}

// Native records use agentId, while replayed child rows can carry subagentId.
export function isMainTranscriptRow(row: TranscriptScope): boolean {
  return !row.isMeta && !row.isSidechain && !row.agentId && !row.subagentId
}

interface PromptSource extends TranscriptScope {
  type: string
  message?: { content?: unknown }
  attachment?: { type?: string; prompt?: unknown }
}

export function mainPromptText(row: PromptSource): string | undefined {
  if (!isMainTranscriptRow(row)) return
  if (row.type === 'attachment') {
    const attachment = row.attachment
    if (attachment?.type === 'queued_command' && typeof attachment.prompt === 'string') return attachment.prompt
    return
  }
  if (row.type !== 'user') return
  const content = row.message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return
  const texts: string[] = []
  for (const block of content) {
    if (block?.type === 'tool_result') return
    if (block?.type === 'text' && typeof block.text === 'string') texts.push(block.text)
  }
  if (texts.length) return texts.join('\n')
}
