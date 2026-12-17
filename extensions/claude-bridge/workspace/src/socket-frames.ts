import { WebSocket } from 'ws'
import { partsOf } from '../../browser-client/src/message-parts.js'
import { MAX_BUFFER, MAX_FRAME } from '../../browser-client/src/socket-limits.js'
import type { HostFrame } from '@kamin/bridge-contracts/workspace-protocol'

export async function postFrame(socket: WebSocket, frame: HostFrame): Promise<boolean> {
  if (socket.readyState !== WebSocket.OPEN) return false
  const text = JSON.stringify(frame)
  const bytes = Buffer.byteLength(text)
  const available = MAX_BUFFER - socket.bufferedAmount
  const reject = () => { socket.close(4008, 'Client too slow'); return false }
  if (bytes > available) return reject()
  const send = (post: string) => new Promise<boolean>(resolve => socket.send(post, error => resolve(!error)))
  if (bytes <= MAX_FRAME) return send(text)

  // Check the encoded envelopes before sending any part. Escaping JSON again
  // can push the actual queue past its limit even when the original fits.
  const posts: string[] = []
  let remaining = available
  const parts = partsOf(text)
  if (!parts?.length) return reject()
  for (const part of parts) {
    const post = JSON.stringify(part)
    remaining -= Buffer.byteLength(post)
    if (remaining < 0) return reject()
    posts.push(post)
  }
  return (await Promise.all(posts.map(send))).every(Boolean)
}
