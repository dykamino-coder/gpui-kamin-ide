// Draft contract: only text and references to files that are already uploaded.
import type { WorkspaceDraft } from '@kamin/bridge-submissions'
export type { WorkspaceDraft }
export type WorkspaceDraftUpdate = { text: string; attachments?: WorkspaceDraft['attachments'] }
export interface WorkspaceDraftState extends Partial<ReturnedOver> { revision: number; value: WorkspaceDraft; manifest?: string }
/** Nothing but messages that came back was written into the draft since revision `over`. A page with
 *  text typed over that revision or a later one puts the `asked` ones before it and saves it naming
 *  the revision: the host then keeps the others beside the draft. */
export interface ReturnedOver {
  over: number
  returned: ReadonlyArray<{ revision: number; value: WorkspaceDraft; /** The person took it back. */ asked?: boolean | undefined }>
}
export interface WorkspaceDraftWireState extends Partial<ReturnedOver> { revision: number; value: WorkspaceDraftUpdate; manifest?: string }
export interface WorkspaceDraftReply { accepted: boolean; state: WorkspaceDraftState }
export interface WorkspaceDraftWireReply { accepted: boolean; state: WorkspaceDraftWireState }
export const emptyDraft = (): WorkspaceDraft => ({ text: '', attachments: [] })

/** A draft that crossed a boundary (a page, a server receipt, a store), checked
 *  against the contract, and what of it could not be kept. */
export interface CheckedDraft { draft: WorkspaceDraft; unrestored: string[] }
export interface RefusalRestore extends CheckedDraft { id: string }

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
  const paths = new Set<string>()
  const unrestored: string[] = []
  for (const item of Array.isArray(attachments) ? attachments : []) {
    if (!validAttachment(item)) {
      unrestored.push(attachmentLabel(item))
      continue
    }
    const { path, name, ext, dataUri } = item
    if (paths.has(path)) continue
    paths.add(path)
    kept.push({ path, name, ext, ...(dataUri === undefined ? {} : { dataUri }) })
  }
  return { draft: { text, attachments: kept }, unrestored }
}

/** The contract of one draft attachment (the draft store checks the same). */
export function validAttachment(item: unknown): item is WorkspaceDraft['attachments'][number] {
  const { path, name, ext, dataUri } = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
  return typeof path === 'string' && !!path && typeof name === 'string' && typeof ext === 'string' &&
    (dataUri === undefined || hasImageDataPrefix(dataUri))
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

/** The most UTF-8 bytes a stored draft holds (text and attachment list). A
 *  refused message goes back to its draft, so this is never below the largest
 *  message a server takes (its input budget, see draft-state tests). */
export const MAX_DRAFT_BYTES = 8 * 1024 * 1024

export const utf8Bytes = (text: string): number => new TextEncoder().encode(text).length

export const formatBytes = (bytes: number): string =>
  bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${(bytes / 1024).toFixed(1)} KB`

/** Why a message cannot be sent because of its size, or nothing. `limit` is
 *  the server's own input budget, which it reports for each session; without
 *  it the server alone decides. Said before anything leaves the composer, so
 *  the text stays where it was typed. */
export function messageTooLarge(text: string, limit: number | undefined): string | undefined {
  // Each UTF-16 unit is at most 3 UTF-8 bytes: shorter text needs no count.
  if (limit === undefined || text.length * 3 <= limit) return undefined
  const bytes = utf8Bytes(text)
  if (bytes <= limit) return undefined
  return `Not sent: ${formatBytes(bytes)}, the limit is ${formatBytes(limit)}. ` +
    'Your text is still in the input: shorten it, or save it to a file and give the agent its path.'
}

/** Cheap classification for both clients. Renderers still validate the payload. */
export function hasImageDataPrefix(value: unknown): boolean {
  return typeof value === 'string' && value.startsWith('data:image/')
}
