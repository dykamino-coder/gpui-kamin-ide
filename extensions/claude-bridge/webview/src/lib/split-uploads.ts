import { isFolderUploadPath, isUploadPath } from '@kamin/bridge-client/composer'
import { withoutPasteWrapper, type AttachmentKind } from '@kamin/bridge-submissions'

// Only the trailing upload list produced by useTabSend. The client checks
// the upload location, manifest and digest before returning any bytes.
export function splitUploads(text: string, kinds?: readonly AttachmentKind[]) {
  text = withoutPasteWrapper(text)
  const files: string[] = []
  // Old journals only identify Bridge uploads. A draft receipt also covers
  // links on this machine and gives the exact boundary with typed text.
  const count = kinds?.length
  let end = text.trimEnd().length
  while (end > 0 && files.length < (count ?? 32)) {
    const start = text.lastIndexOf('\n', end - 1) + 1
    const file = text.slice(start, end)
    if (count === undefined && !isUploadPath(file) && !isFolderUploadPath(file)) break
    files.unshift(file)
    end = start - 1
    if (text[end - 1] === '\r') end--
  }
  if (count !== undefined && files.length !== count) return { text, files: [] }
  return { text: files.length ? text.slice(0, Math.max(0, end)) : text, files }
}
