// Drafts a panel kept in its own document storage before the host kept them
// (text, attachment references and image previews under per-tab keys). With
// the host's draft port they are read once per tab, checked by the library's
// one draft check and joined into the host's draft; the text is never dropped
// and an attachment that fails the check is named in the draft notice.
import { canRestorePreview } from '@kamin/bridge-client/composer'
import { storage } from './storage'
import { draftOf, hasImageDataPrefix, unrestoredNotice, type WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'

const TEXT = 'input-draft:'
const ATTACHMENTS = 'input-attachments:'
const PREVIEWS = 'input-attachment-previews:'

export interface LegacyDraft { draft: WorkspaceDraft; notice?: string }

/** Compare raw references before parsing potentially large preview data again. */
export function attachmentSnapshot(tabId: string) {
  return { refs: storage.getItem(ATTACHMENTS + tabId), previews: storage.getItem(PREVIEWS + tabId) }
}

function parsed(key: string): unknown {
  const raw = storage.getItem(key)
  if (raw === null) return undefined
  try { return JSON.parse(raw) } catch { return null }
}

/** A preview stored beside its attachment reference belongs to it when it is
 *  an image's (the draft contract); the reference is then checked as a whole. */
function withStoredPreview(item: unknown, previews: Record<string, unknown>): unknown {
  if (!item || typeof item !== 'object' || (item as { dataUri?: unknown }).dataUri !== undefined) return item
  const preview = previews[(item as { path?: unknown }).path as string]
  return hasImageDataPrefix(preview) ? { ...item, dataUri: preview } : item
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
  storage.batch(() => {
    for (const prefix of [TEXT, ATTACHMENTS, PREVIEWS]) storage.removeItem(prefix + tabId)
  })
}

/** Commit text and file references together. Optional preview bytes may exceed
 *  the host quota, so a failed preview must never undo the actual draft. */
export function writeDocumentDraft(tabId: string, value: WorkspaceDraft, previous: WorkspaceDraft): void {
  const changed = value.attachments !== previous.attachments
  storage.batch(() => {
    if (previous.text !== value.text) {
      if (value.text) storage.setItem(TEXT + tabId, value.text)
      else storage.removeItem(TEXT + tabId)
    }
    if (!changed) return
    if (value.attachments.length) {
      const refs = value.attachments.map(({ path, name, ext }) => ({ path, name, ext }))
      storage.setItem(ATTACHMENTS + tabId, JSON.stringify(refs))
    } else storage.removeItem(ATTACHMENTS + tabId)
    storage.removeItem(PREVIEWS + tabId)
  })
  if (!changed) return
  const previews = value.attachments.filter(a => a.dataUri && !canRestorePreview(a))
  if (!previews.length) return
  try {
    storage.setItem(PREVIEWS + tabId, JSON.stringify(Object.fromEntries(previews.map(a => [a.path, a.dataUri]))))
  } catch (error) { console.warn('Draft previews not saved', error) }
}
