// The preview dev server's two channels: its remote entry (HTTP) and its
// hot-update socket (webpack-dev-server / rspack messages). Neither is a Bridge
// route. This module owns their raw calls, and its reader keeps only the
// messages the hot runtime acts on.

export type DevServerMessage = { type: 'invalid' | 'ok' | 'still-ok' } | { type: 'hash'; data: string }

/** One socket message, or null for anything else (bad JSON, another type, a non-object). */
export function readDevServerMessage(raw: unknown): DevServerMessage | null {
  let value: unknown
  try { value = JSON.parse(String(raw)) } catch { return null }
  if (!value || typeof value !== 'object') return null
  const { type, data } = value as { type?: unknown; data?: unknown }
  if (type === 'invalid' || type === 'ok' || type === 'still-ok') return { type }
  if (type === 'hash') return { type, data: typeof data === 'string' ? data : '' }
  return null
}

/** The remote entry's script text; an error status throws. */
export async function fetchEntry(entry: URL): Promise<string> {
  const response = await fetch(entry, { credentials: 'same-origin', cache: 'no-store' })
  if (!response.ok) throw new Error('Preview dev server is unavailable')
  return response.text()
}

/** Opens the hot-update socket; `receive` hears each message the reader keeps. */
export function openHotSocket(url: string | URL, receive: (message: DevServerMessage) => void): WebSocket {
  const socket = new WebSocket(url)
  socket.onmessage = event => {
    const message = readDevServerMessage(event.data)
    if (message) receive(message)
  }
  return socket
}
