import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { saveAttachmentBytes } from './attachments'
import { imageMime, imageRoot, readCommittedUpload } from './upload-image'

export interface PickedAttachment {
  path: string
  name: string
  ext: string
  base64: string
  mimeType: string
  isImage: boolean
}

/** What the file dialog returned. A file is attached by its own path, whatever
 *  its size: nothing is copied and the agent opens the original. Only an image
 *  is copied, so that the chat can show it later. A browser pick is an upload
 *  that the host has already saved. */
export async function pickedAttachments(files: string[], storage: string, workspace?: string): Promise<PickedAttachment[]> {
  const out: PickedAttachment[] = []
  for (const file of files) {
    const name = path.basename(file)
    const mimeType = imageMime(file) ?? ''
    const uploaded = mimeType ? await readCommittedUpload(file, storage, workspace) : null
    const image = mimeType ? uploaded ?? await fs.readFile(file) : null
    out.push({
      path: image && !uploaded ? await saveAttachmentBytes(image, name, imageRoot(storage, file), randomUUID()) : file,
      name,
      ext: path.extname(file).slice(1).toLowerCase(),
      base64: image?.toString('base64') ?? '',
      mimeType,
      isImage: !!mimeType,
    })
  }
  return out
}
