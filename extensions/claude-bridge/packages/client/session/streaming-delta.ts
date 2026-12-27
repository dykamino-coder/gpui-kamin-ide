/** Retire orphaned text after the same inactivity window on host and renderer. */
export const STREAM_STUB_TTL_MS = 20_000

/** Shared by the authoritative client cache and its disposable UI projection. */
export interface StreamingTextDelta {
  msgId: string
  blockIdx: number
  appendText: string
  /** UTF-16 length of the preceding block on the server. */
  offset?: number
  kind: 'text' | 'thinking'
}

type StreamingMessage = { __streaming?: boolean; message?: { id?: string; content?: unknown } }

export function appendStreamingText(frame: unknown, delta: StreamingTextDelta): boolean {
  const entry = frame as StreamingMessage | null | undefined
  if (entry?.__streaming !== true || entry.message?.id !== delta.msgId ||
      !Number.isSafeInteger(delta.blockIdx) || delta.blockIdx < 0 || typeof delta.appendText !== 'string') return false
  const content = entry.message?.content
  if (typeof content === 'string') {
    if (delta.blockIdx !== 0 || delta.kind !== 'text') return false
    if (delta.offset !== undefined && delta.offset !== content.length) return false
    entry.message = { ...entry.message, content: content + delta.appendText }
    return true
  }
  if (!Array.isArray(content)) return false
  const block = content[delta.blockIdx]
  if (delta.kind !== 'text' && delta.kind !== 'thinking') return false
  if (delta.offset !== undefined && delta.offset !== (block?.[delta.kind] ?? '').length) return false
  if (delta.kind === 'text' && block?.type === 'text') block.text = (block.text ?? '') + delta.appendText
  else if (delta.kind === 'thinking' && block?.type === 'thinking') block.thinking = (block.thinking ?? '') + delta.appendText
  else return false
  return true
}
