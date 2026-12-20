import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import { imageMime } from '../conversation/media'
import { MAX_IMAGE_BYTES } from './codex-media'

interface GeneratedItem {
  id?: unknown
  status?: unknown
  result?: unknown
}

function generatedMime(data: string): string | undefined {
  if (!data || data.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 || data.length % 4 !== 0) return
  if (Buffer.byteLength(data, 'base64') > MAX_IMAGE_BYTES || !/^[a-zA-Z0-9+/]+={0,2}$/.test(data)) return
  // The signature fits in 12 bytes. Keep the original base64 for the journal.
  return imageMime(Buffer.from(data.slice(0, 16), 'base64'))
}

/** Some clients send a raw Responses completion as well as a ThreadItem.
 * Remember ids only. Never open savedPath or resolve a file id from the model. */
export class GeneratedImages {
  private readonly seen = new Set<string>()

  complete(item: GeneratedItem, turnId: string, base: { threadId: string; at: number }): AgentEvent[] {
    const id = typeof item.id === 'string' ? item.id : ''
    const key = JSON.stringify([base.threadId, turnId, id])
    if (this.seen.has(key)) return []
    const data = typeof item.result === 'string' ? item.result : ''
    const mime = item.status === 'completed' && id && generatedMime(data)
    if (!mime) {
      const message = item.status === 'failed' ? 'Image generation failed' : 'Generated image unavailable'
      return [{ ...base, turnId, kind: 'notice', imageId: id, level: 'warning', message }]
    }
    this.seen.add(key)
    if (this.seen.size > 128) this.seen.delete(this.seen.values().next().value!)
    return [
      {
        ...base,
        turnId,
        id,
        kind: 'message.assistant',
        text: '',
        image: { type: 'image', source: { type: 'base64', media_type: mime, data } },
      },
    ]
  }
}
