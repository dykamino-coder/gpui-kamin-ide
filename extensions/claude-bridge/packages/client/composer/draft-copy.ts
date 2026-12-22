import { canRestorePreview } from './upload-reference.js'
import { sentAttachment, type WorkspaceDraft } from './draft.js'

export function copyDraft(draft: WorkspaceDraft): WorkspaceDraft {
  return { text: draft.text, attachments: draft.attachments.map(file => ({ ...file })) }
}

export const equalAttachments = (a: WorkspaceDraft['attachments'], b: WorkspaceDraft['attachments']) => a === b ||
  a.length === b.length && a.every((item, index) => {
    const other = b[index]!
    return item.path === other.path && item.name === other.name && item.ext === other.ext && item.dataUri === other.dataUri
  })
export const equal = (a: WorkspaceDraft, b: WorkspaceDraft) => a.text === b.text && equalAttachments(a.attachments, b.attachments)

/** One immutable attachment snapshot per input array and workspace. */
export function draftSnapshots() {
  const manifests = new WeakMap<WorkspaceDraft['attachments'], WorkspaceDraft['attachments']>()
  return function snapshot(value: WorkspaceDraft): WorkspaceDraft {
    let attachments = manifests.get(value.attachments)
    if (!attachments) {
      // Uploaded images already have a verified client copy. Keep large base64
      // previews out of the draft budget and the cross-view update.
      attachments = value.attachments.map(item => Object.freeze(canRestorePreview(item) ? sentAttachment(item) : { ...item }))
      Object.freeze(attachments)
      manifests.set(value.attachments, attachments)
      manifests.set(attachments, attachments)
    }
    return { text: value.text, attachments }
  }
}
