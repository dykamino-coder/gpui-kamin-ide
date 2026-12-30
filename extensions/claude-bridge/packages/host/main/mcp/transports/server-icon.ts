// Read an MCP icon anonymously, without reusing headers or following redirects.
import { iconLimit, imageUrl } from '../../catalog-icons/image'

export async function downloadServerIcon(src: string, mime?: string): Promise<Buffer | null> {
  if (src.startsWith('data:')) {
    const comma = src.indexOf(',')
    const data = src.slice(comma + 1)
    if (!/^[a-z0-9+/]+={0,2}$/i.test(data)) return null
    const bytes = Buffer.from(data, 'base64')
    return imageUrl(bytes, src.slice(5, comma - 7)) ? bytes : null
  }
  const response = await fetch(src, {
    credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(4000),
  })
  const type = response.headers.get('content-type')?.split(';')[0]?.trim()
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > iconLimit) {
    await response.body?.cancel()
    return null
  }
  const reader = response.body.getReader()
  let size = 0
  const chunks: Uint8Array[] = []
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > iconLimit) { await reader.cancel(); return null }
    chunks.push(value)
  }
  const bytes = Buffer.concat(chunks)
  return imageUrl(bytes, type || mime) ? bytes : null
}
