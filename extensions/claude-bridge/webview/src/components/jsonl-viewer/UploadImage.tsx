import { promptAttachmentName, promptDisplayText, withoutBridgeContext, withoutPasteWrapper } from '@kamin/bridge-submissions'
import { isUploadedImage } from '../../lib/upload-reference'
import { HistoryImage } from './HistoryImage'

// Only the trailing upload list produced by useTabSend. The client checks
// the upload location, manifest and digest before returning any bytes.
export function splitUploads(text: string) {
  text = withoutPasteWrapper(withoutBridgeContext(text))
  const files: string[] = []
  if (!/bridge-upload-|chat-folders/.test(text)) return { text: promptDisplayText(text), files }
  let end = text.trimEnd().length
  while (end > 0 && files.length < 32) {
    const start = text.lastIndexOf('\n', end - 1) + 1
    const file = text.slice(start, end)
    if (!promptAttachmentName(file)) break
    files.unshift(file)
    end = start - 1
    if (text[end - 1] === '\r') end--
  }
  return { text: promptDisplayText(files.length ? text.slice(0, Math.max(0, end)) : text), files }
}

export function UploadImage({ file }: { file: string }) {
  const name = promptAttachmentName(file) ?? file.split(/[\\/]/).pop()!
  if (!isUploadedImage(file)) {
    return <span title={name} style="max-width:100%;overflow-wrap:anywhere">{name}</span>
  }
  return <HistoryImage key={file} file={file} alt={name} />
}
