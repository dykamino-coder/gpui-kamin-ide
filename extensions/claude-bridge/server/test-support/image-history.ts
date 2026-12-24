import type { ContentBlock, JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { LogItem } from '../src/core/conversation/unified-log'

// Distinct 1px PNGs: a user upload, a tool result and a generated image.
export const pixels = [
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNg+M8AAAICAQB7CYF4AAAAAElFTkSuQmCC',
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC',
].map((data) => 'data:image/png;base64,' + data)

export function imageHistory(
  source: 'claude' | 'codex',
  generator: 'antigravity' | 'codex' = 'antigravity',
): LogItem[] {
  const image = (index: number): ContentBlock => ({ type: 'image', source: { type: 'url', url: pixels[index]! } })
  const row = (
    uuid: string,
    engine: 'claude' | 'antigravity' | 'codex',
    type: 'user' | 'assistant',
    content: ContentBlock[],
  ) => ({ uuid, engine, type, sessionId: engine, message: { role: type, content } }) as JsonlEntry
  return [
    row('upload', source, 'user', [{ type: 'text', text: 'Compare these images.' }, image(0)]),
    row('read', source, 'assistant', [
      {
        type: 'tool_use',
        name: source === 'claude' ? 'mcp__user-tools__Read' : 'mcp__bridge__Read',
        id: 'read-photo',
        input: {},
      },
    ]),
    row('result', source, 'user', [{ type: 'tool_result', tool_use_id: 'read-photo', content: [image(1)] }]),
    row('generated', generator, 'assistant', [{ type: 'text', text: 'Generated image:' }, image(2)]),
  ].map((entry, offset) => ({ entry, offset, end: offset + 1 }))
}
