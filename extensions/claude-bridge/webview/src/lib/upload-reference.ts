import { imageMime, MAX_REOPEN_IMAGE_BYTES } from '../../../extension/src/shared/attachment-formats'

// Shape only. readUploadImage verifies the location, manifest and contents.
export function isUploadPath(file: string): boolean {
  return /^(?:[a-z]:[\\/]|\/).*[/\\]bridge-upload-[a-f0-9]{64}[/\\]payload[/\\][^/\\\r\n]+$/i.test(file)
}

export function isUploadedImage(file: string): boolean {
  return !!imageMime(file) && isUploadPath(file)
}

// Preserve inline previews for legacy paths and oversized native picks.
export function canRestorePreview(item: { path: string; dataUri?: string }): boolean {
  return isUploadedImage(item.path) && (!item.dataUri || item.dataUri.length <= Math.ceil(MAX_REOPEN_IMAGE_BYTES / 3) * 4)
}
