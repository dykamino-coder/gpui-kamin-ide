import type { WebSocket as WS } from 'ws'

/** What waits for an answer over each client socket. */
const waiting = new Map<WS, Set<() => void>>()

/** Calls `lost` once when the socket closes or fails, unless the returned
 *  function is called before. A socket has one listener, however many hooks run
 *  over it. */
export function onClientLoss(ws: WS, lost: () => void): () => void {
  let all = waiting.get(ws)
  if (!all) {
    ws.once('close', tellAll)
    ws.once('error', tellAll)
    waiting.set(ws, (all = new Set()))
  }
  all.add(lost)
  return () => {
    if (all.delete(lost) && !all.size && waiting.get(ws) === all) forget(ws)
  }
}

function forget(ws: WS): void {
  waiting.delete(ws)
  ws.off('close', tellAll)
  ws.off('error', tellAll)
}

function tellAll(this: WS): void {
  const all = waiting.get(this)
  forget(this)
  for (const lost of all ?? []) lost()
}
