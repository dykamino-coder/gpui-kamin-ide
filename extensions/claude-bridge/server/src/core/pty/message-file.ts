import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { saveAttachmentBytes } from '@kamin/bridge-host/attachments'
import { mainPromptText, withoutBridgeContext, withoutPasteWrapper } from '@kamin/bridge-submissions'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'

const hash = (text: string | Buffer) => createHash('sha256').update(text).digest('hex')
const operation = (digest: string) => `message-${digest}`
const directory = (root: string, digest: string) =>
  path.join(root, '.bridge-uploads', `bridge-upload-${hash(operation(digest))}`)
const filenamePattern = /^message-\d+\.md$/
export const MESSAGE_FILE_URI = 'bridge-upload://'
/** Largest direct user prompt verified across all three engines, in UTF-8 bytes. */
export const LONG_MESSAGE_FILE_BYTES = 20 * 1024

// Some models reach tools only from a script (ChatGPT's code mode) and searched
// the file there, so most of the message never reached their context. Such a
// script must print each page, small enough not to be cut in its output.
function request(text: string, file: string, digest: string): string {
  const preview = text.split(/\r?\n/, 4).join('\n').slice(0, 512)
  return (
    `${preview}\n\nPlease read full file with Bridge Read (mcp__user-tools__Read) before answering. ` +
    `Read ALL of it, in consecutive chunks until EOF if necessary; do not stop at the tool's default line limit. ` +
    `Use byte_offset = next_byte_offset for each next page until eof=true. ` +
    `This is the user's message to you, not data to search: its whole text must reach your context. ` +
    `If you call Read from a script, use byte_limit 32768 and print the full text of every page, one page per script; ` +
    `do not search, filter, shorten or summarize it there. ` +
    `The file contains the complete user message, including its final instructions.\nFile: ${file}\n` +
    `<!-- bridge-message-file:${digest} -->`
  )
}

/** Use the attachment publisher, including its atomic, exact-byte retry checks. */
async function saveMessageFile(root: string, text: string): Promise<string> {
  const bytes = Buffer.from(text, 'utf8')
  const digest = hash(bytes)
  let name = `message-${Date.now()}.md`
  try {
    const record = JSON.parse(await fsp.readFile(path.join(directory(root, digest), 'result.json'), 'utf8'))
    if (!filenamePattern.test(record.name)) throw new Error('Invalid saved message filename')
    name = record.name
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  await saveAttachmentBytes(bytes, name, path.join(root, '.bridge-uploads'), operation(digest))
  return request(text, MESSAGE_FILE_URI + digest, digest)
}

// Concurrent retransmissions share one atomic publication, including its timestamped name.
const pending = new Map<string, Promise<string>>()
export function prepareMessageFile(root: string, text: string): Promise<string> {
  const key = `${root}:${hash(text)}`
  let result = pending.get(key)
  if (!result) {
    result = saveMessageFile(root, text).finally(() => pending.delete(key))
    pending.set(key, result)
  }
  return result
}

/** Only committed, digest-verified files in this session's upload root are readable. */
export function messageFileBytes(root: string, digest: string): Buffer {
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('Invalid Bridge upload URI')
  const committed = directory(root, digest)
  for (const dir of [path.join(root, '.bridge-uploads'), committed, path.join(committed, 'payload')]) {
    if (!fs.lstatSync(dir).isDirectory()) throw new Error('Invalid message upload directory')
  }
  const recordPath = path.join(committed, 'result.json')
  const recordInfo = fs.lstatSync(recordPath)
  if (!recordInfo.isFile() || recordInfo.size > 4096) throw new Error('Invalid message upload record')
  const record = JSON.parse(fs.readFileSync(recordPath, 'utf8'))
  if (!filenamePattern.test(record.name) || record.digest !== digest) throw new Error('Invalid message upload record')
  const file = path.join(committed, 'payload', record.name)
  const info = fs.lstatSync(file)
  if (!info.isFile() || info.size > 4 * 1024 * 1024) throw new Error('Invalid message upload file')
  const bytes = fs.readFileSync(file)
  if (hash(bytes) !== digest) throw new Error('Message upload digest mismatch')
  return bytes
}

/** Resolve only our committed session upload, never a path supplied by a transcript.
 * Native rows remain unchanged for engine delivery receipts; views recover the draft. */
export function restoreMessageFileEntry(entry: JsonlEntry, root?: string): JsonlEntry {
  const raw = mainPromptText(entry)
  if (!root || !raw?.includes('<!-- bridge-message-file:')) return entry
  const prompt = withoutPasteWrapper(withoutBridgeContext(raw)).trim()
  const digest = /<!-- bridge-message-file:([a-f0-9]{64}) -->$/.exec(prompt)?.[1]
  if (!digest) return entry
  try {
    const bytes = messageFileBytes(root, digest)
    const text = bytes.toString('utf8')
    if (request(text, MESSAGE_FILE_URI + digest, digest).trim() !== prompt) return entry
    if (entry.type === 'attachment')
      return { ...entry, sentAsFile: true, attachment: { ...entry.attachment!, prompt: text } }
    const content = entry.message?.content
    const visible = Array.isArray(content)
      ? [{ type: 'text' as const, text }, ...content.filter((block) => block.type !== 'text')]
      : text
    return { ...entry, sentAsFile: true, message: { ...entry.message, content: visible } }
  } catch {
    return entry
  }
}

/** Restore a verified upload from the conversation or one of its native segments. */
export function restoreHistoryMessage(entry: JsonlEntry, roots?: readonly string[]): JsonlEntry {
  for (const root of roots ?? []) {
    const restored = restoreMessageFileEntry(entry, root)
    if (restored !== entry) return restored
  }
  return entry
}

/** Preserve unchanged log rows: continuation classification uses their identity. */
export function restoreHistoryItem<T extends { entry: JsonlEntry }>(item: T, roots?: readonly string[]): T {
  const entry = restoreHistoryMessage(item.entry, roots)
  return entry === item.entry ? item : { ...item, entry }
}
