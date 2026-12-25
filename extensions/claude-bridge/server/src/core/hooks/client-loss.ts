import type { WebSocket as WS } from 'ws'

/** What waits for an answer over each client socket. */
const waiting = new Map<WS, Set<() => void>>()

/** Calls `lost` when the socket closes or fails, until the returned function is
 *  called. A socket has one listener, however many hooks run over it. */
export function onClientLoss(ws: WS, lost: () => void): () => void {
  const all = waiting.get(ws) ?? new Set()
  if (!all.size) {
    waiting.set(ws, all)
    ws.on('close', tellAll)
    ws.on('error', tellAll)
  }
  all.add(lost)
  return () => {
    if (!all.delete(lost) || all.size) return
    waiting.delete(ws)
    ws.off('close', tellAll)
    ws.off('error', tellAll)
  }
}

function tellAll(this: WS): void {
  for (const lost of [...(waiting.get(this) ?? [])]) lost()
}
