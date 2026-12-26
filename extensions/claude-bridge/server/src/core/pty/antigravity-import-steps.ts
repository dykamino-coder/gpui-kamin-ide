import type { ContentBlock } from '@kamin/bridge-contracts/jsonl-types'
import type { LogItem } from '../conversation/log-read'
import { contentText, portableTurns } from '../conversation/portable-turns'
import { bytes, message } from './antigravity-protobuf'

/** CortexStepUserInput text exactly where the CLI's own USER_INPUT step keeps it:
 * user_response=2 and items=3 as TextOrScopeItem.text=1 (query=1 is deprecated). */
export function userText(text: string | Buffer): Buffer[] {
  return text.length ? [bytes(2, text), bytes(3, bytes(1, text))] : [bytes(2, text)]
}

function images(content: string | ContentBlock[]): Buffer[] {
  if (typeof content === 'string') return []
  return content.flatMap((block) => {
    if (block.type === 'tool_result') return images(block.content)
    if ((block.type as string) !== 'image') return []
    const source = (
      block as unknown as { source?: { type?: string; media_type?: string; data?: string; url?: string } }
    ).source
    // codeium_common.Media: mime_type=1, inline_data=2 (raw bytes), uri=5.
    // The older ImageData/images fields are deprecated and the current CLI
    // projects them as [image] without presenting their pixels to the model.
    if (source?.type === 'base64' && source.data && source.media_type)
      return [message(bytes(1, source.media_type), bytes(2, Buffer.from(source.data, 'base64')))]
    const match = /^data:([^;]+);base64,(.*)$/s.exec(source?.url ?? '')
    if (match) return [message(bytes(1, match[1]!), bytes(2, Buffer.from(match[2]!, 'base64')))]
    return source?.url ? [bytes(5, source.url)] : []
  })
}

export interface Step {
  key: string
  type: number
  field: number
  body: Buffer
  timestamp: string
  status?: number
}
/** The turns of a conversation as steps agy reads back. */
export function steps(items: readonly LogItem[], earlier?: string): Step[] {
  const out: Step[] = []
  const calls = new Map<string, { name: string; encoded: Buffer }>()
  for (const turn of portableTurns(items, 'antigravity', { earlier })) {
    const blocks = typeof turn.content === 'string' ? [{ type: 'text' as const, text: turn.content }] : turn.content
    const timestamp = turn.entry?.timestamp ?? '1970-01-01T00:00:00Z'
    const text = blocks
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
    const pics = images(blocks.filter((b) => b.type !== 'tool_result'))
    const use = blocks.filter((b): b is Extract<ContentBlock, { type: 'tool_use' }> => b.type === 'tool_use')
    if (turn.role === 'assistant') {
      const encoded = use.map((b) => {
        // portableTurns retains only answered calls with a nonempty id.
        const call = message(bytes(1, b.id!), bytes(2, b.name), bytes(3, JSON.stringify(b.input ?? {})))
        calls.set(b.id!, { name: b.name, encoded: call })
        return bytes(7, call)
      })
      if (text || encoded.length)
        out.push({ key: turn.key, timestamp, type: 15, field: 20, body: message(bytes(1, text), ...encoded) })
      // USER_INPUT is the native agy image carrier. Keep an assistant's
      // attachment as data with its provenance rather than inventing a
      // PLANNER_RESPONSE protobuf field.
      if (pics.length)
        out.push({
          key: `${turn.key}:media`,
          timestamp,
          type: 14,
          field: 19,
          body: message(
            ...userText('Attachment from the preceding assistant response.'),
            ...pics.map((p) => bytes(9, p)),
          ),
        })
    } else {
      if (text || pics.length)
        out.push({
          key: turn.key,
          timestamp,
          type: 14,
          field: 19,
          body: message(...userText(text), ...pics.map((p) => bytes(9, p))),
        })
      for (const b of blocks)
        if (b.type === 'tool_result') {
          const call = calls.get(b.tool_use_id)
          if (!call) throw new Error('Antigravity import has an unmatched tool result')
          out.push({
            key: `${turn.key}:result:${b.tool_use_id}`,
            timestamp,
            type: 38,
            // Real cortex.proto CortexStepStatus: ERROR=7, DONE=3.
            status: b.is_error ? 7 : 3,
            field: 47,
            body: message(
              bytes(1, 'bridge'),
              bytes(2, call.encoded),
              bytes(3, contentText(b.content)),
              ...images(b.content).map((p) => bytes(6, p)),
            ),
          })
        }
    }
  }
  return out
}
