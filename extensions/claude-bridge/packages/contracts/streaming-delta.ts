/** Retire orphaned text after the same inactivity window on host and renderer. */
export const STREAM_STUB_TTL_MS = 20_000

/** Shared by the authoritative client cache and its disposable UI projection. */
export interface StreamingTextDelta {
  msgId: string
  blockIdx: number
  appendText: string
  kind: 'text' | 'thinking'
}

export function appendStreamingText(entry: any, delta: StreamingTextDelta): boolean {
  if (entry?.__streaming !== true || entry.message?.id !== delta.msgId ||
      !Number.isSafeInteger(delta.blockIdx) || delta.blockIdx < 0 || typeof delta.appendText !== 'string') return false
  const content = entry.message?.content
  if (!Array.isArray(content)) return false
  const block = content[delta.blockIdx]
  if (delta.kind === 'text' && block?.type === 'text') block.text = (block.text ?? '') + delta.appendText
  else if (delta.kind === 'thinking' && block?.type === 'thinking') block.thinking = (block.thinking ?? '') + delta.appendText
  else return false
  return true
}
