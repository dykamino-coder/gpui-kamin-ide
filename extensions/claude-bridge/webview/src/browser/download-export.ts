export function downloadExport(payload: Record<string, unknown>): boolean {
  const link = document.createElement('a')
  link.download = String(payload.name)
  if (typeof payload.ticket === 'string' && /^[a-f0-9-]{36}$/.test(payload.ticket)) {
    link.href = '/bridge/export/' + payload.ticket
  } else if (typeof payload.base64 === 'string') {
    // Compatibility with workspace hosts predating streaming exports.
    const binary = atob(payload.base64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }))
    link.href = url
    setTimeout(() => URL.revokeObjectURL(url), 30000)
  } else throw new Error('Missing workspace download')
  link.click()
  return true
}
