import { hasImageDataPrefix } from '@kamin/bridge-contracts/workspace-draft'

// Both hosts send the same prefix the chat would keep after ingest. The
// archive and tools panels still read the original records. Images and tool
// references must remain decodable, even if wrapped in a JSON string.
const KEEP_PREFIX = 16_384

/** A string that IS (or wraps) a base64 image — must never be truncated. Cheap
 *  checks only; the real parse happens later in ToolResultBlock, on screen. */
function looksLikeImage(s: string): boolean {
  const t = s.trimStart()
  if (hasImageDataPrefix(t)) return true
  if ((t.startsWith('{') || t.startsWith('[')) && /"type"\s*:\s*"(image|attachment|tool_reference)"/.test(t)) return true
  return false
}

/** Prefix + original length for an over-threshold text body; null to leave as-is. */
function trimText(s: string): { text: string; full: number } | null {
  if (s.length <= KEEP_PREFIX || looksLikeImage(s)) return null
  // V8 retains the entire source through a single slice. Joining two
  // non-empty parts materializes just the prefix in Chromium and Node.
  const text = [s.slice(0, 1), s.slice(1, KEEP_PREFIX)].join('')
  return { text, full: s.length }
}

interface Block { type?: string; content?: unknown; text?: string; _fullLen?: number }
interface Row { message?: { content?: unknown } }

export function previewBlock(block: Block): Block {
  if (block?.type !== 'tool_result' || block._fullLen !== undefined) return block
  const value = block.content
  if (typeof value === 'string') {
    const cut = trimText(value)
    return cut ? { ...block, content: cut.text, _fullLen: cut.full } : block
  }
  if (!Array.isArray(value)) return block
  let full = 0
  let copy: Block[] | undefined
  for (let i = 0; i < value.length; i++) {
    const item = value[i] as Block
    if (typeof item?.text !== 'string') continue
    full += item.text.length
    const cut = trimText(item.text)
    if (cut) (copy ??= value.slice())[i] = { ...item, text: cut.text }
  }
  return copy ? { ...block, content: copy, _fullLen: full } : block
}

/** Copy only the path to an oversized result. Ordinary rows retain identity. */
function chatPreview<T>(row: T): T {
  const message = (row as Row | null)?.message
  const blocks = message?.content
  if (!Array.isArray(blocks)) return row
  let copy: Block[] | undefined
  for (let i = 0; i < blocks.length; i++) {
    const block = previewBlock(blocks[i])
    if (block !== blocks[i]) (copy ??= blocks.slice())[i] = block
  }
  return copy ? { ...row, message: { ...message, content: copy } } : row
}

export function projectForChat<T>(rows: T[]): T[] {
  let copy: T[] | undefined
  for (let i = 0; i < rows.length; i++) {
    const row = chatPreview(rows[i]!)
    if (row !== rows[i]) (copy ??= rows.slice())[i] = row
  }
  return copy ?? rows
}
