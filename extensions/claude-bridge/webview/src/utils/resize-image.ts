const MAX_EDGE = 1920
const JPEG_QUALITY = 0.9

// Decode directly from the file. Only the final attachment crosses IPC as
// base64, even when the original screenshot exceeds the browser upload limit.
export async function resizeImage(file: File, mime: string): Promise<Blob | null> {
  const bitmap = await createImageBitmap(file)
  try {
    const { width, height } = bitmap
    const longest = Math.max(width, height)
    if (longest <= MAX_EDGE) return null
    const scale = MAX_EDGE / longest
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const format = mime === 'image/png' ? 'image/png' : 'image/jpeg'
    return new Promise(resolve => canvas.toBlob(resolve, format, JPEG_QUALITY))
  } finally {
    bitmap.close()
  }
}
