import { BROWSER_FILE_BYTES, BROWSER_UPLOAD_ERROR } from '@kamin/bridge-contracts/browser-file-limits'
import { imageFileName, imageMime } from '@kamin/bridge-contracts/attachment-formats'
import { encodeBase64 } from '@kamin/bridge-ui/base64'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { isBrowserHost } from './webview-api'
import { resizeImage } from '../utils/resize-image'
import type { TransferFile } from './transfer-files'
import { captureDraftOwner, startDraftOperation } from './draft-owner'
import { ownErrors } from './own-errors'

// Register the entire batch before reading bytes; failures do not stop siblings
// and stay on their items in the input.
export function attachFiles(bridge: KaminBridgeApi, files: TransferFile[], owner = captureDraftOwner()): void {
  if (!owner) return
  let previous = Promise.resolve()
  for (const source of files) {
    const preceding = previous
    let payload: { base64: string; mime: string } | undefined
    const op = startDraftOperation(owner, source.name || 'Attachment', async (id, signal) => {
      await preceding
      signal.throwIfAborted()
      if (!payload) {
        const file = 'file' in source ? await new Promise<File>((ok, fail) => source.file(ok, fail)) : source
        signal.throwIfAborted()
        let body: Blob = file
        let mime = file.type && file.type !== 'application/octet-stream' ? file.type : imageMime(file.name) ?? ''
        if (mime.startsWith('image/')) {
          try {
            const resized = await resizeImage(file, mime)
            if (resized) { body = resized; mime = resized.type }
          } catch (error) { console.warn('Could not resize attachment; saving original bytes', error) }
          signal.throwIfAborted()
        }
        if (isBrowserHost() && body.size > BROWSER_FILE_BYTES) throw new Error(BROWSER_UPLOAD_ERROR)
        const bytes = new Uint8Array(await body.arrayBuffer())
        signal.throwIfAborted()
        payload = { base64: encodeBase64(bytes), mime }
      }
      signal.throwIfAborted()
      const { base64, mime } = payload
      const physicalName = imageFileName(source.name || 'attachment', mime)
      const path = await ownErrors(bridge).saveDroppedFile(base64, physicalName, id)
      signal.throwIfAborted()
      if (!path) throw new Error('The host did not save the attachment.')
      const name = source.name || path.split(/[/\\]/).pop() || 'attachment'
      return { attachments: [{ path, name, ext: name.includes('.') ? name.split('.').pop()!.toLowerCase() : '',
        dataUri: mime.startsWith('image/') ? `data:${mime};base64,${base64}` : undefined }] }
    })
    // A queued item may be discarded before its predecessor finishes.
    previous = Promise.all([preceding, op.done]).then(() => {})
  }
}
