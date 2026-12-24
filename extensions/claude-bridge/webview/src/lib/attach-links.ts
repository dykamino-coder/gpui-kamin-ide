import { folderAttachment } from './attach-folder'
import { startDraftOperation, type DraftOwner } from './draft-owner'

export interface LinkedItem { path: string; name: string; folder: boolean }

/** Attach files and folders of this machine by their own paths. Nothing is
 *  read or copied, so their size does not matter: the agent opens them. */
export function attachLinks(items: readonly LinkedItem[], owner: DraftOwner): void {
  if (!items.length) return
  const attachments = items.map(({ path, name, folder }) => folder
    ? folderAttachment(path, name)
    : { path, name, ext: name.includes('.') ? name.split('.').pop()!.toLowerCase() : '' })
  startDraftOperation(owner, items[0]!.name, async () => ({ attachments }))
}
