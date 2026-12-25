// Claude accepts images only on the user side of the Messages API. Keep
// attribution in the unified log. Only the Bridge import in the CLI journal
// gets a hidden context record, also when repairing a pre-fix import.
import { createHash } from 'node:crypto'
import { BRIDGE_MESSAGE_ID_PREFIX, BRIDGE_PROMPT_ID_PREFIX } from '@kamin/bridge-contracts/engine-accounting'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'

export function claudeImageContext(row: JsonlEntry): JsonlEntry[] | undefined {
  const message = row.message
  if (
    row.type !== 'assistant' ||
    typeof row.uuid !== 'string' ||
    typeof message?.id !== 'string' ||
    !message.id.startsWith(BRIDGE_MESSAGE_ID_PREFIX) ||
    !Array.isArray(message.content)
  )
    return
  const images = message.content.filter((block) => block?.type === 'image')
  if (!images.length) return
  const rest = message.content.filter((block) => block?.type !== 'image')
  const hash = createHash('sha256')
    .update('bridge-image:' + row.uuid)
    .digest('hex')
  // For a mixed turn put images before the assistant, so tool_use remains
  // adjacent to its tool_result. The final record retains the original UUID.
  const uuid = rest.length
    ? `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`
    : row.uuid
  const context: JsonlEntry & { promptId: string } = {
    ...row,
    uuid,
    type: 'user',
    isMeta: true,
    promptId: BRIDGE_PROMPT_ID_PREFIX + hash.slice(0, 24),
    message: {
      role: 'user',
      content: [{ type: 'text', text: '[Image output from the previous assistant]' }, ...images],
    },
  }
  if (!rest.length) return [context]
  return [context, { ...row, parentUuid: uuid, message: { ...message, content: rest } }]
}
