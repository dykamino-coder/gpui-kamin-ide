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

/** Joiners and variation selectors: the Claude CLI keeps or drops one by the letters around it. */
export const JOINERS = /[\u200c\u200d\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/gu

/** What the person wrote of a prompt, as far as the CLI keeps it. A tag of a paste that was in the
 * text itself comes back escaped. */
function visiblePrompt(text: string): string {
  const visible = withoutPasteWrapper(withoutBridgeContext(text)).replace(JOINERS, '')
  return visible.includes('<\\') ? withoutPasteWrapper(visible.replace(/<\\(\/?pasted_content)/g, '<$1')) : visible
}

// Compare the whole prompt. A preview or common prefix is not a receipt.
export function normalizePrompt(text: string): string {
  const visible = visiblePrompt(text).trim()
  // Most transcript text already has canonical spaces. Avoid rebuilding every
  // word of a large historical prompt just to compare it with one pending send.
  return /[^\S ]| {2}/.test(visible) ? visible.replace(/\s+/g, ' ') : visible
}

const PICTURE = /^(?:\/|[a-z]:[\\/]).*\.(?:png|jpe?g|gif|webp)$/i
const PICTURE_TAG = /\[Image #\d+\]/g

/** The pictures' rows the CLI took out of the text that was sent: each other row of it was seen, in
 * the same order, and nothing else was. Undefined when it is another text. The CLI's module compares
 * by the same function (server/src/cli-mod/hooks/own-text.js, which can import nothing from here). */
export function takenRows(sent: readonly string[], seen: readonly string[]): string[] | undefined {
  const taken: string[] = []
  let at = 0
  for (const row of sent) {
    if (at < seen.length && row === seen[at]) at++
    else if (PICTURE.test(row.trim())) taken.push(row)
    else return undefined
  }
  return at === seen.length ? taken : undefined
}

function picturedRows(text: string): { tags: number; rows: string[] } {
  const visible = visiblePrompt(text)
  const rows = visible.replace(PICTURE_TAG, '').split('\n').map(normalizePrompt)
  return { tags: visible.match(PICTURE_TAG)?.length ?? 0, rows: rows.filter(Boolean) }
}

/** A key that a prompt with pictures and the row the CLI stored of it share: Claude Code takes a
 * line that is a picture's path out of the text and puts `[Image #n]` in front instead, unless it
 * cannot read the picture. An equal key is no receipt yet: `samePictured` says so. */
export function picturedPrompt(text: string): string | undefined {
  const { tags, rows } = picturedRows(text)
  const words = rows.filter((row) => !PICTURE.test(row))
  const pictures = tags + rows.length - words.length
  return pictures ? `${pictures} ${words.join(' ')}` : undefined
}

/** `seen` is the row of the prompt that was sent, picture for picture. A tag names no file: the
 * CLI writes the files it took into a row of their own (`sources`). */
export function samePictured(sent: string, seen: string, sources?: readonly string[]): boolean {
  const own = picturedRows(sent)
  const row = picturedRows(seen)
  const taken = takenRows(own.rows, row.rows)
  if (taken?.length !== row.tags - own.tags) return false
  return !sources || taken.join('\n') === sources.map(normalizePrompt).join('\n')
}

const SOURCE = /^\[Image: source: (.*)\]$/

/** The files of the pictures of the prompt `uuid`, from the row the CLI stores next to it. A picture
 * from the clipboard has none. */
export function pictureSources(row: PromptSource | undefined, uuid: string | undefined): string[] | undefined {
  const content = row?.isMeta && uuid && row.parentUuid === uuid ? row.message?.content : undefined
  if (!Array.isArray(content) || !content.length) return
  const sources = content.map((block) => SOURCE.exec(String(block?.text))?.[1])
  return sources.every((source) => source !== undefined) ? (sources as string[]) : undefined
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
  parentUuid?: string | null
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
