// Message content in the form Claude Code writes it to its transcript.

import type { ContentBlock } from '@kamin/bridge-contracts/jsonl-types'
import { inlineMedia } from '../conversation/media'

/** An image as the CLI writes it: a base64 source with its media type. A
 *  data URL (older ChatGPT rows) becomes one; another URL is told as text. */
function claudeImage(block: ContentBlock): ContentBlock {
  const source = (block as { source?: { type?: string; url?: string } }).source
  if (source?.type !== 'url' || typeof source.url !== 'string') return block
  const inline = inlineMedia(source.url)
  if (inline) return { type: 'image', source: inline }
  return { type: 'text', text: /^data:/i.test(source.url) ? '[image]' : `[image: ${source.url}]` }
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
