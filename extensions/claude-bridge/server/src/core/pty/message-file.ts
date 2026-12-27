import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { manifestLayout } from '../conversation/manifest'
import { createHash } from 'node:crypto'
import { saveAttachmentBytes } from '@kamin/bridge-host/attachments'
import { promptManifest } from '../conversation/upload-manifest'
import { messageFilePrompt, withoutBridgeContext, withoutPasteWrapper } from '@kamin/bridge-submissions'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'

const hash = (text: string | Buffer) => createHash('sha256').update(text).digest('hex')
const operation = (digest: string) => `message-${digest}`
const directory = (root: string, digest: string) =>
  path.join(root, '.bridge-uploads', `bridge-upload-${hash(operation(digest))}`)
const filenamePattern = /^message-\d+\.md$/
export const MESSAGE_FILE_URI = 'bridge-upload://'

const scriptHint =
  `This is the user's message to you, not data to search: its whole text must reach your context. ` +
  `If you call Read from a script, use byte_limit 32768 and print the full text of every page, one page per script; ` +
  `do not search, filter, shorten or summarize it there. `

function request(
  text: string,
  file: string,
  digest: string,
  legacy = false,
  oldPreview = false,
  hint = scriptHint,
): string {
  const prefix = text.split(/\r?\n/, 4).join('\n').slice(0, 512)
  // A terminal encodes a lone high surrogate as U+FFFD. Keep new previews
  // intact and accept the historical terminal representation on replay.
  const preview = prefix.replace(/[\uD800-\uDBFF]$/, oldPreview ? '\uFFFD' : '')
  return (
    `${preview}\n\nPlease read full file with Bridge Read${legacy ? ' (mcp__user-tools__Read)' : ''} before answering. ` +
    `Read ALL of it, in consecutive chunks until EOF if necessary; do not stop at the tool's default line limit. ` +
    `Use byte_offset = next_byte_offset for each next page until eof=true. ` +
    hint +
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
export function messageFileBytes(roots: string | readonly string[], digest: string): Buffer {
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('Invalid Bridge upload URI')
  // Before the first engine switch the original upload belongs to the native
  // segment. A later Read and a history replay must resolve the same bytes.
  const first = typeof roots === 'string' ? roots : roots[0]
  if (!first) throw new Error('No active session upload directory')
  try {
    return readCommitted(first, digest)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    const candidates =
      typeof roots === 'string' ? (manifestLayout(first)?.segments.map((s) => s.settingsDir) ?? []) : roots
    for (const root of new Set(candidates)) {
      if (!root || root === first) continue
      try {
        return readCommitted(root, digest)
      } catch (next) {
        if ((next as NodeJS.ErrnoException).code !== 'ENOENT') throw next
      }
    }
    throw error
  }
}

function readCommitted(root: string, digest: string): Buffer {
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
  return root ? restoreHistoryMessage(entry, root) : entry
}

/** Inspect the prompt once, even in conversations with many engine switches. */
export function verifiedMessageText(entry: unknown, roots?: readonly string[] | string): string | undefined {
  if (!roots?.length) return
  const raw = messageFilePrompt(entry)
  if (!raw) return
  const prompt = withoutPasteWrapper(withoutBridgeContext(raw)).trim()
  const digest = /<!-- bridge-message-file:([a-f0-9]{64}) -->$/.exec(prompt)?.[1]
  if (!digest) return
  try {
    const bytes = messageFileBytes(roots, digest)
    const text = bytes.toString('utf8')
    const uri = MESSAGE_FILE_URI + digest
    const hint = prompt.includes(scriptHint) ? scriptHint : ''
    const matches = (legacy: boolean) =>
      request(text, uri, digest, legacy, false, hint).trim() === prompt ||
      (prompt.includes('\uFFFD') && request(text, uri, digest, legacy, true, hint).trim() === prompt)
    if (matches(false) || matches(true)) return text
  } catch {
    // Missing or damaged upload. Leave the original receipt visible.
  }
}

export function restoreHistoryMessage(entry: JsonlEntry, roots?: readonly string[] | string): JsonlEntry {
  const text = verifiedMessageText(entry, roots)
  if (text === undefined) return entry
  const delivered = entry.type === 'attachment' ? entry.attachment! : undefined
  const content = delivered ? delivered.prompt : entry.message?.content
  const visible = Array.isArray(content)
    ? [{ type: 'text' as const, text }, ...content.filter((block) => block?.type !== 'text')]
    : text
  if (delivered) return { ...entry, sentAsFile: true, attachment: { ...delivered, prompt: visible } }
  return { ...entry, sentAsFile: true, message: { ...entry.message, content: visible } }
}

/** Preserve unchanged log rows: continuation classification uses their identity. */
export function restoreHistoryItem<T extends { entry: JsonlEntry }>(item: T, roots?: readonly string[]): T {
  const entry = restoreHistoryMessage(item.entry, roots)
  const uploads = promptManifest(item.entry, roots)
  return uploads ? { ...item, entry, uploads } : entry === item.entry ? item : { ...item, entry }
}
