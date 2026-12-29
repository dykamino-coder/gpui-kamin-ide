import { createHash } from 'node:crypto'

/** What a message was composed from: the input's text and attachments. */
export interface SentSource {
  text: string
  attachments: ReadonlyArray<{ path: string }>
}

/** What `pty-submit-text` was composed from: its draft argument when the
 *  page sent one (the message differs from the input, send-message.ts), else
 *  the message itself with no attachments. */
export function sentSource(message: string, draft: unknown): SentSource {
  if (draft && typeof draft === 'object') {
    const { text, attachments } = draft as { text?: unknown; attachments?: unknown }
    if (typeof text === 'string' && Array.isArray(attachments) &&
        attachments.every((item) => !!item && typeof (item as { path?: unknown }).path === 'string')) {
      return { text, attachments: attachments as Array<{ path: string }> }
    }
  }
  return { text: message, attachments: [] }
}

/** Whether two drafts are the same text with the same files. */
export const draftDigest = (draft: SentSource): string =>
  createHash('sha256').update(JSON.stringify([draft.text, draft.attachments.map((item) => item.path)])).digest('hex')
