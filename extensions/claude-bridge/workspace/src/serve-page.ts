import { createHash } from 'node:crypto'
import { WebSocket } from 'ws'
import { parseClientFrame, wireAnswerFrame, wireRefusedFrame } from '@kamin/bridge-contracts/workspace-protocol'
import { agreeWire } from '@kamin/bridge-contracts/wire-versions'
import type { ClientView, HostAttachment } from './protocol.js'

const MAX_INFLIGHT = 64

export function servePage(socket: WebSocket, view: ClientView, attachment: HostAttachment, owner: string | undefined, cookie: string) {
  let inflight = 0
  // The page's first command names its workspace wire (absent: 1, a page of 1.0.182).
  let agreed = false, refused = false
  socket.on('message', (raw, binary) => {
    if (socket.readyState !== WebSocket.OPEN) return
    if (binary || inflight >= MAX_INFLIGHT) { socket.close(4008, 'Input limit'); return }
    let frame
    try { frame = parseClientFrame(raw.toString()) }
    catch { socket.close(4002, 'Invalid frame'); return }
    if (refused) return
    if (!agreed && (frame.kind === 'invoke' || frame.kind === 'send')) {
      agreed = true
      const wire = agreeWire('workspace', (frame as { wire?: unknown }).wire)
      if (!wire.ok) {
        refused = true
        void view.postMessage(wireRefusedFrame(wire.refusal))
          .finally(() => socket.close(4002, 'Workspace wire refused'))
        return
      }
      // Only a page that named its wire reads the answer; a 1.0.182 page gets none.
      const offered = (frame as { wire?: unknown }).wire
      if (offered !== undefined) {
        const answer = wireAnswerFrame(wire.version)
        // Only opted-in pages ask for a storage partition. Negotiate before
        // mounting or resuming the renderer, including after a cookie change.
        if ((frame as { submissionOwner?: unknown }).submissionOwner === true) {
          void view.postMessage({ ...answer, owner: owner ?? createHash('sha256').update('page-outbox:' + cookie).digest('hex') })
          return
        }
        void view.postMessage(answer)
      }
    }
    // At once: a page asks whether anything gets through at all.
    if (frame.kind === 'send' && frame.channel === 'workspace:ping') {
      void view.postMessage({ kind: 'event', channel: 'workspace:pong', args: [] })
      return
    }
    inflight++
    void Promise.resolve().then(() => attachment.receive(frame)).catch(() => {
      // Backend replies carry handler errors. Unexpected failures close the view.
      socket.close(1011, 'Host dispatch failed')
    }).finally(() => { inflight-- })
  })
}
