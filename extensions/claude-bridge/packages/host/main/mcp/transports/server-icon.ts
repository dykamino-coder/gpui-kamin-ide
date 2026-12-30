// Read an MCP icon anonymously, without reusing headers or following redirects.

export async function downloadServerIcon(src: string, budget: { left: number }, signal: AbortSignal) {
  signal.throwIfAborted()
  if (src.startsWith('data:')) {
    const comma = src.indexOf(',')
    const data = src.slice(comma + 1)
    if (!/^[a-z0-9+/]+={0,2}$/i.test(data) || Buffer.byteLength(data, 'base64') > budget.left) return null
    const bytes = Buffer.from(data, 'base64')
    budget.left -= bytes.length
    return { bytes, type: src.slice(5, comma - 7) }
  }
  const response = await fetch(src, { credentials: 'omit', redirect: 'error', signal })
  const type = response.headers.get('content-type')?.split(';')[0]?.trim()
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > budget.left) {
    await response.body?.cancel()
    return null
  }
  const reader = response.body.getReader()
  const buffer = Buffer.alloc(budget.left)
  let size = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    if (signal.aborted || value.length > budget.left) {
      budget.left = 0
      await reader.cancel()
      return null
    }
    buffer.set(value, size)
    size += value.length
    budget.left -= value.length
  }
  return { bytes: buffer.subarray(0, size), type }
}
