// Durable structural provenance for composer uploads. Native CLIs often keep
// only the submitted text; a path-looking line alone is never an attachment.
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { capabilitiesOf } from '@kamin/bridge-contracts/engine-capabilities'
import { withoutPasteWrapper } from '@kamin/bridge-submissions'
import { withoutContextBlocks } from '../engine/context-block'

const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const directory = (owner: string) => path.join(process.cwd(), 'data', 'submission-attachments', digest(owner))
const receiptName = (text: string) => `${digest(withoutContextBlocks(text))}.json`

export function rememberAttachments(engine: string, nativeId: string, text: string, paths: string[]): void {
  if (!paths.length) return
  const file = path.join(directory(`${engine}\0${nativeId}`), receiptName(text))
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(temporary, JSON.stringify(paths), { mode: 0o600 })
    fs.renameSync(temporary, file)
  } finally {
    fs.rmSync(temporary, { force: true })
  }
}

/** The conversations are deleted; the files themselves go with their session directory. */
export function forgetAttachments(engines: Iterable<string>, ids: ReadonlySet<string>): void {
  for (const engine of engines)
    for (const id of ids) fs.rmSync(directory(`${engine}\0${id}`), { recursive: true, force: true })
}

/** One history batch. Most sessions never uploaded a file. Remember missing
 * directories only for this batch, never cache permission to read a path. */
export function attachmentLookup() {
  const directories = new Map<string, string | null>()
  return (engine: string, nativeId: string, text: string, sharedId?: string): string[] => {
    let name: string | undefined
    // Older watchers replaced the journal id with this chat's public id.
    for (const id of sharedId && sharedId !== nativeId ? [nativeId, sharedId] : [nativeId]) {
      const owner = `${engine}\0${id}`
      let dir = directories.get(owner)
      if (dir === undefined) {
        const candidate = directory(owner)
        dir = fs.statSync(candidate, { throwIfNoEntry: false }) ? candidate : null
        directories.set(owner, dir)
      }
      if (!dir) continue
      name ??= receiptName(text)
      let file = path.join(dir, name)
      if (!fs.statSync(file, { throwIfNoEntry: false })) {
        // Native journals can add a paste envelope. Bridge projections keep literal tags.
        // Keep exact receipts first and only accept a full match in this chat.
        if (capabilitiesOf(engine)?.transcript !== 'native') continue
        const unwrapped = withoutPasteWrapper(text)
        if (unwrapped === text) continue
        file = path.join(dir, receiptName(unwrapped))
        if (!fs.statSync(file, { throwIfNoEntry: false })) continue
      }
      try {
        const value: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
        return Array.isArray(value) && value.every((item) => typeof item === 'string') ? value : []
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
    return []
  }
}

export function submittedAttachments(engine: string, nativeId: string, text: string, sharedId?: string): string[] {
  return attachmentLookup()(engine, nativeId, text, sharedId)
}
