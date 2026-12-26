/** Enforce a caller's decoded byte limit even with compression or no Content-Length. */
export async function remoteMedia(url: string, limit?: number) {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) })
  const declared = response.headers.get('content-type')?.split(';')[0] ?? 'application/octet-stream'
  const oversized =
    limit !== undefined &&
    !response.headers.has('content-encoding') &&
    Number(response.headers.get('content-length')) > limit
  if (!response.ok || oversized) {
    await response.body?.cancel().catch(() => {})
    throw new Error(oversized ? 'Media too large' : `Media read failed: HTTP ${response.status}`)
  }
  if (limit === undefined || !response.body) return { bytes: Buffer.from(await response.arrayBuffer()), declared }
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > limit) throw new Error('Media too large')
    if (chunk.length) chunks.push(chunk)
  }
  return { bytes: Buffer.concat(chunks, size), declared }
}
