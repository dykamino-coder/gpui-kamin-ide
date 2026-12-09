// Контракт черновика: только текст и ссылки на уже загруженные файлы.
export interface WorkspaceDraft {
  text: string
  attachments: { path: string; name: string; ext: string; dataUri?: string }[]
}
export type WorkspaceDraftUpdate = { text: string; attachments?: WorkspaceDraft['attachments'] }
export interface WorkspaceDraftState { revision: number; value: WorkspaceDraft; manifest?: string }
export interface WorkspaceDraftWireState { revision: number; value: WorkspaceDraftUpdate; manifest?: string }
export interface WorkspaceDraftReply { accepted: boolean; state: WorkspaceDraftState }
export interface WorkspaceDraftWireReply { accepted: boolean; state: WorkspaceDraftWireState }
export const emptyDraft = (): WorkspaceDraft => ({ text: '', attachments: [] })

/** A draft that crossed a boundary (a page, a server receipt, a store), checked
 *  against the contract, and what of it could not be kept. */
export interface CheckedDraft { draft: WorkspaceDraft; unrestored: string[] }

/** The one check of a composer draft for every host and page. The contract is
 *  strict: an attachment needs its path, name and ext, and a preview only of an
 *  image. Nothing is guessed: an attachment that does not meet it is named in
 *  `unrestored` for the caller to report, and the text is always kept.
 *  Undefined when the value is no draft at all (no text). */
export function draftOf(value: unknown): CheckedDraft | undefined {
  if (!value || typeof value !== 'object') return undefined
  const { text, attachments } = value as { text?: unknown; attachments?: unknown }
  if (typeof text !== 'string') return undefined
  const kept: WorkspaceDraft['attachments'] = []
  const unrestored: string[] = []
  for (const item of Array.isArray(attachments) ? attachments : []) {
    if (!validAttachment(item)) {
      unrestored.push(attachmentLabel(item))
      continue
    }
    const { path, name, ext, dataUri } = item
    if (kept.some(a => a.path === path)) continue
    kept.push({ path, name, ext, ...(dataUri === undefined ? {} : { dataUri }) })
  }
  return { draft: { text, attachments: kept }, unrestored }
}

/** The contract of one draft attachment (the draft store checks the same). */
export function validAttachment(item: unknown): item is WorkspaceDraft['attachments'][number] {
  const { path, name, ext, dataUri } = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
  return typeof path === 'string' && !!path && typeof name === 'string' && typeof ext === 'string' &&
    (dataUri === undefined || (typeof dataUri === 'string' && dataUri.startsWith('data:image/')))
}

/** How a draft notice names an attachment it could not keep. */
export function attachmentLabel(item: unknown): string {
  const { name, path } = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
  if (typeof name === 'string' && name) return name
  if (typeof path === 'string' && path) return path.split(/[\\/]/).pop() || path
  return 'an attachment'
}

/** The notice for attachments a returned draft could not keep. */
export function unrestoredNotice(unrestored: readonly string[]): string {
  return `Not returned to the draft: ${unrestored.join(', ')} (incomplete file reference; attach it again).`
}

/** An attachment as a composer sends it with a message: the complete
 *  reference the contract requires (path, name, ext). Its preview stays out
 *  of the wire (the preview is optional, and a large image's would ride every
 *  send); the composer draws it again from the file. */
export function sentAttachment(item: { path: string; name: string; ext: string }): WorkspaceDraft['attachments'][number] {
  return { path: item.path, name: item.name, ext: item.ext }
}
