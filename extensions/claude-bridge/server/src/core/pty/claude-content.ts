// Message content in the form Claude Code writes it to its transcript.

import type { ContentBlock } from '@kamin/bridge-contracts/jsonl-types'

const DATA_URL = /^data:([\w+.-]+\/[\w+.-]+);base64,(.*)$/s

/** An image as the CLI writes it: a base64 source with its media type. A
 *  data URL (codex's form) becomes one; another URL is told as text. */
function claudeImage(block: ContentBlock): ContentBlock {
  const source = (block as { source?: { type?: string; url?: string } }).source
  if (source?.type !== 'url' || typeof source.url !== 'string') return block
  const m = DATA_URL.exec(source.url)
  if (!m) return { type: 'text', text: `[image: ${source.url}]` }
  return { type: 'image', source: { type: 'base64', media_type: m[1]!, data: m[2]! } } as unknown as ContentBlock
}

/** Content in the CLI's form: images (a tool result's too) as it writes them. */
export function claudeContent(content: string | ContentBlock[]): string | ContentBlock[] {
  if (typeof content === 'string') return content
  return content.map((b) =>
    (b.type as string) === 'image'
      ? claudeImage(b)
      : b.type === 'tool_result'
        ? { ...b, content: claudeContent(b.content) }
        : b,
  )
}
