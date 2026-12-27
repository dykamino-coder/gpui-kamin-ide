import type { ContentBlock } from '@kamin/bridge-contracts/jsonl-types'
import { isPromptImage, type Uploads } from './submission-attachments'

export function uploadBlocks(content: string | ContentBlock[], uploads: Uploads): ContentBlock[] {
  const explicit = new Set<string>()
  if (Array.isArray(content))
    for (const block of content) {
      if ((block.type === 'image' || block.type === 'attachment') && block.source.type === 'url')
        explicit.add(block.source.url)
    }
  const expanded: ContentBlock[] = typeof content === 'string' ? [{ type: 'text', text: content }] : [...content]
  for (const upload of uploads) {
    const file = upload.path
    if (explicit.has(file)) continue
    explicit.add(file)
    if (isPromptImage(upload)) {
      expanded.push({ type: 'attachment', source: { type: 'url', url: file } })
    } else {
      const kind = upload.ext === '/' ? 'folder' : 'file'
      expanded.push({ type: 'text', text: '\nWorkspace ' + kind + ': ' + JSON.stringify(file) })
    }
  }
  return expanded
}

export function containsMedia(content: string | ContentBlock[]): boolean {
  return (
    Array.isArray(content) &&
    content.some(
      (block) =>
        block.type === 'image' ||
        block.type === 'attachment' ||
        (block.type === 'tool_result' && containsMedia(block.content)),
    )
  )
}
