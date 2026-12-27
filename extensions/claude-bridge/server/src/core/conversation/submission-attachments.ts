// Durable structural provenance for composer uploads. Native CLIs often keep
// only the submitted text; a path-looking line alone is never an attachment.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { parseNavigationDraft, type NavigationDraft } from '@kamin/bridge-submissions/navigation'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { legacyUploads } from './legacy-uploads'
import { replaceFile } from '../utils/replace-file'

const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const directory = (owner: string) => path.join(process.cwd(), 'data', 'submission-attachments', digest(owner))
// A legacy text hash cannot identify a row. Never open a workspace file on that evidence alone.
const receiptName = (uuid: string) => `row-${digest(uuid)}.json`
export type Uploads = NavigationDraft['attachments']
export const isPromptImage = (a: Uploads[number]) => a.ext !== '/' && /\.(png|jpe?g|gif|webp)$/i.test(a.path)

/** A previously read image belongs only to this exact submission. */
export function uploadFile(engine: string, owner: string, id: string, file: string) {
  return path.join(directory(engine + '\0' + owner), 'image-' + digest(JSON.stringify([id, file])) + '.json')
}

export function rememberAttachments(
  engine: string,
  nativeId: string,
  uuid: string,
  uploads: Uploads,
  id?: string,
): void {
  if (!uuid || !uploads.length) return
  const file = path.join(directory(`${engine}\0${nativeId}`), receiptName(uuid))
  fs.mkdirSync(path.dirname(file), { recursive: true })
  replaceFile(file, JSON.stringify({ id, attachments: uploads }))
}

/** The conversations are deleted; the files themselves go with their session directory. */
export function forgetAttachments(engines: Iterable<string>, ids: ReadonlySet<string>): void {
  for (const engine of engines)
    for (const id of ids) fs.rmSync(directory(`${engine}\0${id}`), { recursive: true, force: true })
}

/** One history batch. Most sessions never uploaded a file. Remember missing
 * directories only for this batch, never cache permission to read a path. */
export function attachmentLookup(log = '') {
  const legacy = legacyUploads(log)
  const directories = new Map<string, string | null>()
  return (
    engine: string,
    nativeId: string,
    uuid: string,
    sharedId?: string,
    entry?: JsonlEntry,
  ): { owner: string; cacheOwner?: string; id?: string; attachments: Uploads } | undefined => {
    if (!uuid) return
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
      name ??= receiptName(uuid)
      const file = path.join(dir, name)
      if (!fs.statSync(file, { throwIfNoEntry: false })) {
        const attachments = entry && legacy(entry, dir)
        if (attachments) return { owner: id, attachments }
        continue
      }
      try {
        const value = JSON.parse(fs.readFileSync(file, 'utf8'))
        const draft = parseNavigationDraft({ text: '', attachments: value?.attachments })
        if (draft)
          return { owner: id, id: typeof value.id === 'string' ? value.id : undefined, attachments: draft.attachments }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
  }
}

export function submittedAttachments(engine: string, nativeId: string, uuid: string, sharedId?: string): Uploads {
  return attachmentLookup()(engine, nativeId, uuid, sharedId)?.attachments ?? []
}
