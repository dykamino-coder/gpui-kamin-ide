import { isUploadPath, isUploadedImage } from '../../lib/upload-reference'
import { HistoryImage } from './HistoryImage'

// Only the trailing upload list produced by useTabSend. The client checks
// the upload location, manifest and digest before returning any bytes.
export function splitUploads(text: string) {
  const files: string[] = []
  if (!text.includes('bridge-upload-')) return { text, files }
  let end = text.trimEnd().length
  while (end > 0 && files.length < 32) {
    const start = text.lastIndexOf('\n', end - 1) + 1
    const file = text.slice(start, end)
    if (!isUploadPath(file)) break
    files.unshift(file)
    end = start - 1
    if (text[end - 1] === '\r') end--
  }
  return { text: files.length ? text.slice(0, Math.max(0, end)) : text, files }
}

export function UploadImage({ file }: { file: string }) {
  const name = file.split(/[\\/]/).pop()!
  if (!isUploadedImage(file)) {
    return <span title={file} style="max-width:100%;overflow-wrap:anywhere">{name}</span>
  }
  return <HistoryImage key={file} file={file} alt={name} />
}
