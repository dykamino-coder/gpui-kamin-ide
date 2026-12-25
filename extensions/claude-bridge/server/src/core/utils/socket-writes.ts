import type { WebSocket } from 'ws'
import type { Socket } from 'node:net'

interface Writes {
  listeners: Set<() => void>
  completed: (error?: Error) => void
}
const writes = new WeakMap<WebSocket, Writes>()

function state(ws: WebSocket): Writes {
  let entry = writes.get(ws)
  if (entry) return entry
  const listeners = new Set<() => void>()
  let queued = false
  const deliver = () => {
    queued = false
    for (const listener of [...listeners]) if (listeners.has(listener)) listener()
  }
  entry = {
    listeners,
    completed: (error) => {
      if (error || queued || !listeners.size) return
      queued = true
      queueMicrotask(deliver)
    },
  }
  writes.set(ws, entry)
  return entry
}

/** One callback per socket, including compression writes that finish after drain. */
export function socketWriteCompleted(ws: WebSocket): (error?: Error) => void {
  return state(ws).completed
}

/** A pending operation follows actual writes, with no clock while backpressured. */
export function onSocketWritable(ws: WebSocket, listener: () => void): () => void {
  const entry = state(ws)
  entry.listeners.add(listener)
  const socket = (ws as WebSocket & { _socket?: Socket })._socket
  if (entry.listeners.size === 1) socket?.on('drain', entry.completed)
  let active = true
  const stop = () => {
    if (!active) return
    active = false
    entry.listeners.delete(listener)
    if (!entry.listeners.size) socket?.off('drain', entry.completed)
    ws.off?.('close', stop)
  }
  ws.once?.('close', stop)
  return stop
}
