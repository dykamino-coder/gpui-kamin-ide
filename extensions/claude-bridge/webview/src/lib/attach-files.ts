import type { KaminBridgeApi } from '../../shared/types'
import { resizeImageBase64 } from '../utils/resize-image'
import { captureDraftOwner, startDraftOperation } from './draft-owner'

// Register the entire batch before reading bytes; failures do not stop siblings.
export function attachFiles(bridge: KaminBridgeApi, files: File[], owner = captureDraftOwner()): void {
  if (!owner) return
  let previous = Promise.resolve()
  for (const file of files) {
    const preceding = previous
    let payload: { base64: string; mime: string } | undefined
    const op = startDraftOperation(owner, file.name || 'Attachment', async (id, signal) => {
      await preceding
      signal.throwIfAborted()
      if (!payload) {
        const bytes = new Uint8Array(await file.arrayBuffer())
        let binary = ''
        for (let offset = 0; offset < bytes.length; offset += 8192) {
          binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
        }
        let base64 = btoa(binary)
        let mime = file.type
        if (mime.startsWith('image/')) {
          const resized = await resizeImageBase64(base64, mime)
          base64 = resized.base64; mime = resized.mime
        }
        payload = { base64, mime }
      }
      signal.throwIfAborted()
      const { base64, mime } = payload
      const path = await bridge.saveDroppedFile(base64, file.name || 'attachment', id)
      signal.throwIfAborted()
      if (!path) throw new Error('The host did not save the attachment.')
      const name = file.name || path.split(/[/\\]/).pop() || 'attachment'
      return { attachments: [{ path, name, ext: name.includes('.') ? name.split('.').pop()!.toLowerCase() : '',
        dataUri: mime.startsWith('image/') ? `data:${mime};base64,${base64}` : undefined }] }
    })
    previous = op.done
  }
}
