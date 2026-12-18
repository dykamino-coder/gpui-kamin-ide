import { imageMime, MAX_REOPEN_IMAGE_BYTES } from '@kamin/bridge-contracts/attachment-formats'

// Shape only. readUploadImage verifies the location, manifest and contents.
export function isUploadPath(file: string): boolean {
  return /^(?:[a-z]:[\\/]|\/).*[/\\]bridge-upload-[a-f0-9]{64}[/\\]payload[/\\][^/\\\r\n]+$/i.test(file)
}

// folderReceiver publishes only completed uploads under chat-folders/<UUID>/<name>.
export function isFolderUploadPath(file: string): boolean {
  return /^(?:[a-z]:[\\/]|\/).*[/\\]chat-folders[/\\][a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}[/\\][^/\\\r\n]+$/i.test(file)
}

export function isUploadedImage(file: string): boolean {
  return !!imageMime(file) && isUploadPath(file)
}

// Preserve inline previews for legacy paths and oversized native picks.
export function canRestorePreview(item: { path: string; dataUri?: string }): boolean {
  return isUploadedImage(item.path) && (!item.dataUri || item.dataUri.length <= Math.ceil(MAX_REOPEN_IMAGE_BYTES / 3) * 4)
}
