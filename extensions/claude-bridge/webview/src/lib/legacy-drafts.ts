// Drafts a panel kept in its own document storage before the host kept them
// (text, attachment references and image previews under per-tab keys). With
// the host's draft port they are read once per tab, checked by the library's
// one draft check and joined into the host's draft; the text is never dropped
// and an attachment that fails the check is named in the draft notice.
import { storage } from './storage'
import { draftOf, unrestoredNotice, type WorkspaceDraft } from '../../shared/workspace-draft'

const TEXT = 'input-draft:'
const ATTACHMENTS = 'input-attachments:'
const PREVIEWS = 'input-attachment-previews:'

export interface LegacyDraft { draft: WorkspaceDraft; notice?: string }

function parsed(key: string): unknown {
  const raw = storage.getItem(key)
  if (raw === null) return undefined
  try { return JSON.parse(raw) } catch { return null }
}

/** A preview stored beside its attachment reference belongs to it when it is
 *  an image's (the draft contract); the reference is then checked as a whole. */
export function withStoredPreview(item: unknown, previews: Record<string, unknown>): unknown {
  if (!item || typeof item !== 'object' || (item as { dataUri?: unknown }).dataUri !== undefined) return item
  const preview = previews[(item as { path?: unknown }).path as string]
  return typeof preview === 'string' && preview.startsWith('data:image/') ? { ...item, dataUri: preview } : item
}

/** The tab's document-stored draft, checked; undefined when there is none. */
export function readLegacyDraft(tabId: string): LegacyDraft | undefined {
  const text = storage.getItem(TEXT + tabId)
  const refs = parsed(ATTACHMENTS + tabId)
  const previews = parsed(PREVIEWS + tabId)
  if (text === null && refs === undefined && previews === undefined) return undefined
  const unreadable = refs !== undefined && !Array.isArray(refs)
  const shown = previews && typeof previews === 'object' ? previews as Record<string, unknown> : {}
  const items = (Array.isArray(refs) ? refs : []).map(item => withStoredPreview(item, shown))
  const checked = draftOf({ text: text ?? '', attachments: items })!
  const notice = checked.unrestored.length ? unrestoredNotice(checked.unrestored)
    : unreadable ? 'Earlier draft attachments could not be read; attach them again.' : undefined
  return { draft: checked.draft, ...(notice ? { notice } : {}) }
}

/** Forgets the tab's document-stored draft once the host holds it. */
export function clearLegacyDraft(tabId: string): void {
  for (const prefix of [TEXT, ATTACHMENTS, PREVIEWS]) storage.removeItem(prefix + tabId)
}
