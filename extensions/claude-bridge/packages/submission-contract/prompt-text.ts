import type { SubmissionDraft } from './wire-types.js'
import { withoutBridgeContext } from './bridge-context.js'

// The Claude CLI can store pasted input inside a wrapper:
//   <pasted_content id="9459">\n…text…\n</pasted_content id="9459">
// The wrapper is the CLI's record of how the text arrived, not part of what the
// user wrote. The chat and the queue matcher compare and show the text alone.
// Shared by the CLI receipt tracker, webview and browser workspace host.

const WRAPPED = /<pasted_content id="([^"]*)">\n?([\s\S]*?)\n?<\/pasted_content id="\1">/g

export function withoutPasteWrapper(text: string): string {
  if (!text.includes('<pasted_content')) return text
  const unwrapped = text.replace(WRAPPED, (_all, _id: string, inner: string) => inner)
  return unwrapped === text ? text : unwrapped.trim()
}

export type AttachmentKind = 'file' | 'folder'

/** The composer appends one line per attachment after the text and editor
 * context. Only a matching draft can mark those lines as attachments. */
export function draftAttachmentKinds(text: string, draft?: SubmissionDraft): AttachmentKind[] | undefined {
  // A person can paste even a Bridge upload path as plain text. Explicit
  // zero distinguishes this from a legacy journal with no receipt at all.
  if (!draft?.attachments.length)
    return /bridge-upload-|chat-folders/.test(text) && hasPromptAttachment(text) ? [] : undefined
  const files = draft.attachments
  if (files.some(a => !a.path || /[\r\n]/.test(a.path))) return
  const suffix = files.map(a => a.path).join('\n')
  if (text !== suffix && !text.endsWith('\n' + suffix)) return
  return files.map(a => a.ext === '/' ? 'folder' : 'file')
}

// The paths the client appends after a prompt for its attachments (webview
// useTabSend): an uploaded file and a dropped folder. They are references for
// the engine; a person reads their names. Shape only, never an authority.
const ATTACHMENT =
  /^(?:[a-z]:[\\/]|\/).*[/\\](?:bridge-upload-[a-z0-9]+[/\\]payload|chat-folders[/\\][0-9a-f-]{36})[/\\]([^/\\\r\n]+?)[/\\]?$/i
const PASTE_TAG = /<\/?pasted_content\b[^>]*>/gi

/** A user prompt as a person reads it outside the chat (a title, a
 *  notification): without the context Bridge adds and the CLI's paste
 *  wrapper, also a tag left unpaired, and with each attachment path shown as
 *  its file or folder name. The one projection for every such place. */
export function promptDisplayText(text: string): string {
  const visible = withoutPasteWrapper(withoutBridgeContext(text)).replace(PASTE_TAG, '')
  if (!/bridge-upload-|chat-folders/.test(visible)) return visible.trim()
  return visible
    .split(/\r?\n/)
    .map((line) => ATTACHMENT.exec(line.trim())?.[1] ?? line)
    .join('\n')
    .trim()
}

/** Whether the prompt carries an attachment reference the client appended. */
export function hasPromptAttachment(text: string): boolean {
  return text.split(/\r?\n/).some((line) => ATTACHMENT.test(line.trim()))
}

// Compare the whole prompt. A preview or common prefix is not a receipt.
export function normalizePrompt(text: string): string {
  const visible = withoutPasteWrapper(withoutBridgeContext(text)).trim()
  // Most transcript text already has canonical spaces. Avoid rebuilding every
  // word of a large historical prompt just to compare it with one pending send.
  return /[^\S ]| {2}/.test(visible) ? visible.replace(/\s+/g, ' ') : visible
}

const PICTURE = /\[Image #\d+\]|^(?:\/|[a-z]:[\\/]).*\.(?:png|jpe?g|gif|webp)\s*$/gim

/** A prompt with pictures, the same for the text that was sent and for the row the CLI
 * stored: Claude Code takes every line that is a picture's path out of the text and puts
 * `[Image #n]` in front instead. Then come the pictures, by path or tag. Nothing without a picture. */
export function picturedPrompt(text: string): string[] {
  const seen: string[] = []
  const words = withoutBridgeContext(text).replace(PICTURE, (at) => (seen.push(at.trim()), ''))
  return seen.length ? [`${seen.length} ${normalizePrompt(words)}`, ...seen] : seen
}

export interface TranscriptScope {
  isMeta?: boolean
  isSidechain?: boolean
  agentId?: string
  subagentId?: string
}

// Native records use agentId, while replayed child rows can carry subagentId.
export function isMainTranscriptRow(row: TranscriptScope): boolean {
  return !row.isMeta && !row.isSidechain && !row.agentId && !row.subagentId
}

interface PromptSource extends TranscriptScope {
  type: string
  message?: { content?: unknown }
  attachment?: { type?: string; prompt?: unknown }
}

export function mainPromptText(row: PromptSource): string | undefined {
  if (!isMainTranscriptRow(row)) return
  // A message given to a running turn is an attachment. With a pasted picture its
  // prompt is a list of blocks, like the content of a user row.
  const delivered = row.type === 'attachment' && row.attachment?.type === 'queued_command'
  if (!delivered && row.type !== 'user') return
  const content = delivered ? row.attachment!.prompt : row.message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return
  const texts: string[] = []
  for (const block of content) {
    if (block?.type === 'tool_result') return
    if (block?.type === 'text' && typeof block.text === 'string') texts.push(block.text)
  }
  if (texts.length) return texts.join('\n')
}

/** The server verifies the receipt before restoring the original. */
export function messageFilePrompt(entry: unknown): string | undefined {
  const row = entry as (PromptSource & { sentAsFile?: boolean }) | null
  if (!row || row.sentAsFile) return
  const text = mainPromptText(row)
  return text?.includes('<!-- bridge-message-file:') ? text : undefined
}

/** Shared direct prompt limit in UTF-8 bytes. */
export const LONG_MESSAGE_FILE_BYTES = 20 * 1024
