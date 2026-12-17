// One format table for the picker, clipboard, dropped files and history.
export const MAX_REOPEN_IMAGE_BYTES = 16 * 1024 * 1024
const formats = new Map(Object.entries({
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', svg: 'image/svg+xml', avif: 'image/avif', bmp: 'image/bmp',
}))
export const imageExtensions = [...formats.keys()]

export function imageMime(file: string): string | undefined {
  const dot = file.lastIndexOf('.')
  if (dot <= Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\')) + 1) return
  return formats.get(file.slice(dot + 1).toLowerCase())
}

export function imageFileName(name: string, mime: string): string {
  if (imageMime(name) === mime) return name
  const extension = imageExtensions.find(ext => formats.get(ext) === mime)
  if (!extension) return name
  const dot = name.lastIndexOf('.')
  return (dot > 0 ? name.slice(0, dot) : name) + '.' + extension
}

export function clipboardImageName(mime: unknown): string {
  if (typeof mime !== 'string') throw new Error('Invalid clipboard image type')
  const name = imageFileName('pasted-image', mime.toLowerCase())
  if (!imageMime(name)) throw new Error('Unsupported clipboard image type')
  return name
}
