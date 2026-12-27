import { createHash } from 'node:crypto'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { mainPromptText } from '@kamin/bridge-submissions'
import { signedContexts, withoutSignedPrefix } from '../engine/context-block'
import { parseUploads, type Uploads } from './submission-attachments'

const prefix = '<bridge-context>\nBridge uploads v1 '
const suffix = '\n</bridge-context>'

/** Only the outgoing history projection loses the manifest. The native
 * row is still needed for receipt recovery and engine handoff. */
export function displayUploads(row: JsonlEntry): JsonlEntry {
  if (!mainPromptText(row)?.includes(prefix)) return row
  const queued = row.type === 'attachment' ? row.attachment : undefined
  const content = queued ? queued.prompt : row.message?.content
  const visible =
    typeof content === 'string'
      ? withoutSignedPrefix(content, prefix)
      : content?.map((block) =>
          block.type === 'text' && typeof block.text === 'string'
            ? { ...block, text: withoutSignedPrefix(block.text, prefix) }
            : block,
        )
  if (queued) return { ...row, attachment: { ...queued, prompt: visible } }
  return { ...row, message: { ...row.message, content: visible } }
}

export interface UploadManifest {
  cacheOwner?: string
  owner: string
  id: string
  attachments: Uploads
}

/** The CLI journal has no separate metadata field. Keep the manifest inside the
 * same authenticated record as its prompt, even before any receipt exists. */
export function uploadContext(chat: string | undefined, root: string | undefined, id: string, attachments?: Uploads) {
  const owner = chat ?? (root && rootKey(root))
  if (!owner || !id || !attachments?.length) return null
  const data = JSON.stringify({ owner, id, attachments }).replaceAll('<', '\\u003c')
  return prefix + data + suffix
}

// A new CLI may assign its first native ID only after writing its first row.
export function rootKey(root: string) {
  return 'root:' + createHash('sha256').update(root).digest('hex')
}

export function promptManifest(entry: JsonlEntry, roots?: readonly string[]): UploadManifest | undefined {
  const text = mainPromptText(entry)
  if (!text?.includes(prefix)) return
  for (const block of signedContexts(text).reverse()) {
    if (!block.startsWith(prefix) || !block.endsWith(suffix)) continue
    try {
      const { owner, id, attachments } = JSON.parse(block.slice(prefix.length, -suffix.length))
      const files = parseUploads(attachments)
      if (typeof owner === 'string' && typeof id === 'string' && id && files?.length)
        return {
          cacheOwner: owner,
          owner: entry.sessionId && roots?.some((root) => rootKey(root) === owner) ? entry.sessionId : owner,
          id,
          attachments: files,
        }
    } catch {
      // A malformed block is not authority to open a file.
    }
  }
}
