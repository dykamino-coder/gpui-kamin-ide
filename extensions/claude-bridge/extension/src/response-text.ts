/** Limit decoded response bytes even for compressed and chunked bodies. */
export async function responseText(response: Response, maxBytes?: number): Promise<string> {
  if (!maxBytes || !response.body) return response.text()
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let size = 0
  try {
    for (;;) {
      const next = await reader.read()
      if (next.done) return text + decoder.decode()
      size += next.value.byteLength
      if (size > maxBytes) throw new Error('Bridge response exceeds the browser limit')
      text += decoder.decode(next.value, { stream: true })
    }
  } finally { await reader.cancel().catch(() => {}) }
}
