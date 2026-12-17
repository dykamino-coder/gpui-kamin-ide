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

function request(text: string, file: string, digest: string): string {
  const preview = text.split(/\r?\n/, 4).join('\n').slice(0, 512)
  return (
    `${preview}\n\nPlease read full file with your file-reading tool before answering. ` +
    `Read ALL of it, in consecutive chunks until EOF if necessary; do not stop at the tool's default line limit. ` +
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
  const file = await saveAttachmentBytes(bytes, name, path.join(root, '.bridge-uploads'), operation(digest))
  return request(text, file, digest)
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

/** Resolve only our committed session upload, never a path supplied by a transcript.
 * Native rows remain unchanged for engine delivery receipts; views recover the draft. */
export function restoreMessageFileEntry(entry: JsonlEntry, root?: string): JsonlEntry {
  const raw = mainPromptText(entry)
  if (!root || !raw?.includes('<!-- bridge-message-file:')) return entry
  const prompt = withoutPasteWrapper(withoutBridgeContext(raw)).trim()
  const digest = /<!-- bridge-message-file:([a-f0-9]{64}) -->$/.exec(prompt)?.[1]
  if (!digest) return entry
  try {
    const committed = directory(root, digest)
    for (const dir of [path.join(root, '.bridge-uploads'), committed, path.join(committed, 'payload')]) {
      if (!fs.lstatSync(dir).isDirectory()) return entry
    }
    const record = JSON.parse(fs.readFileSync(path.join(committed, 'result.json'), 'utf8'))
    if (!filenamePattern.test(record.name) || record.digest !== digest) return entry
    const file = path.join(committed, 'payload', record.name)
    const info = fs.lstatSync(file)
    if (!info.isFile() || info.size > 4 * 1024 * 1024) return entry
    const bytes = fs.readFileSync(file)
    if (hash(bytes) !== digest) return entry
    const text = bytes.toString('utf8')
    if (request(text, file, digest).trim() !== prompt) return entry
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
