import { attachmentRange } from '@kamin/bridge-contracts/file-tool-contract'
import type { PtySession } from '../types/pty'
import { MEDIA_URI, readMedia } from '../conversation/media'
import { MESSAGE_FILE_URI, messageFileBytes } from './message-file'

/** Server-owned attachments use the existing Bridge Read gateway, not the remote client's fs. */
export function readServerAttachment(session: PtySession, input: Record<string, unknown>) {
  const uri = input.file_path
  if (typeof uri !== 'string') return
  if (uri.startsWith(MEDIA_URI)) {
    if (!session.conversation) throw new Error('No active conversation for Bridge media')
    return readMedia(session.conversation.dir, uri, input)
  }
  if (!uri.startsWith(MESSAGE_FILE_URI)) return
  const { offset: start, limit } = attachmentRange(input, MESSAGE_FILE_URI)
  const root = session.conversation?.dir ?? session.settingsDir
  if (!root) throw new Error('No active session upload directory')
  const digest = uri.slice(MESSAGE_FILE_URI.length)
  const bytes = messageFileBytes(root, digest)
  if (start > bytes.length || (start < bytes.length && (bytes[start]! & 0xc0) === 0x80))
    throw new Error('Upload byte_offset must be a UTF-8 character boundary within the file')
  let end = Math.min(bytes.length, start + limit)
  while (end > start && end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--
  if (end === start && start < bytes.length) throw new Error('Increase byte_limit to fit the next UTF-8 character')
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          text: bytes.subarray(start, end).toString('utf8'),
          encoding: 'utf8',
          sha256: digest,
          byte_offset: start,
          next_byte_offset: end,
          total_bytes: bytes.length,
          eof: end === bytes.length,
        }),
      },
    ],
  }
}
