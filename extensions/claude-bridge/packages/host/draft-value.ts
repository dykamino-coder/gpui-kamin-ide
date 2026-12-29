// What a stored or received draft may hold.
import { MAX_DRAFT_BYTES, validAttachment, type WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'

export const TOO_LARGE = 'This draft exceeds 8 MiB. Shorten the text or send some files separately.'
export const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

export function value(input: unknown, cold = true): WorkspaceDraft {
  if (!object(input) || typeof input.text !== 'string' || Buffer.byteLength(input.text) > MAX_DRAFT_BYTES ||
      !Array.isArray(input.attachments) ||
      Object.keys(input).some(key => !['text', 'attachments'].includes(key))) throw new Error('Invalid workspace draft')
  if (input.attachments.length > 32) throw new Error('A message can include up to 32 files. Remove some files and send them separately.')
  const attachments = input.attachments.map(item => {
    // The library's attachment contract, plus what the store bounds.
    if (!object(item) || !validAttachment(item) || ![item.path, item.name, item.ext].every(field => field.length <= 4096) ||
        Object.keys(item).some(key => !['path', 'name', 'ext', 'dataUri'].includes(key))) throw new Error('Invalid draft attachment')
    return { path: item.path, name: item.name, ext: item.ext, ...(item.dataUri === undefined ? {} : { dataUri: item.dataUri }) }
  }) as WorkspaceDraft['attachments']
  const draft: WorkspaceDraft = { text: input.text, attachments }
  for (const item of attachments) Object.freeze(item)
  Object.freeze(attachments)
  if (cold && Buffer.byteLength(JSON.stringify(draft)) > MAX_DRAFT_BYTES) throw new Error(TOO_LARGE)
  return draft
}
