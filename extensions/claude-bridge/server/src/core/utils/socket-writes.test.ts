import { EventEmitter } from 'node:events'
import type { WebSocket } from 'ws'
import { describe, expect, it, vi } from 'vitest'
import { onSocketWritable, socketWriteCompleted } from './socket-writes'

describe('socket write wakeups', () => {
  it('coalesces actual completions and native drain, and releases both listeners', async () => {
    const ws = Object.assign(new EventEmitter(), { _socket: new EventEmitter() })
    const socket = ws as unknown as WebSocket
    const wake = vi.fn()
    const stop = onSocketWritable(socket, wake)
    expect(socketWriteCompleted(socket)).toBe(socketWriteCompleted(socket))
    ws._socket.emit('drain')
    socketWriteCompleted(socket)()
    await Promise.resolve()
    expect(wake).toHaveBeenCalledTimes(1)
    stop()
    ws._socket.emit('drain')
    socketWriteCompleted(socket)()
    await Promise.resolve()
    expect(wake).toHaveBeenCalledTimes(1)
    expect(ws._socket.listenerCount('drain')).toBe(0)
    expect(ws.listenerCount('close')).toBe(0)
  })

  it('stops pending wakeups on close and does not spin when a retry subscribes again', async () => {
    const ws = Object.assign(new EventEmitter(), { _socket: new EventEmitter() })
    const socket = ws as unknown as WebSocket
    const wake = vi.fn(() => {
      stop()
      stop = onSocketWritable(socket, wake)
    })
    let stop = onSocketWritable(socket, wake)
    socketWriteCompleted(socket)()
    await Promise.resolve()
    expect(wake).toHaveBeenCalledTimes(1)
    socketWriteCompleted(socket)()
    ws.emit('close')
    await Promise.resolve()
    expect(wake).toHaveBeenCalledTimes(1)
    expect(ws._socket.listenerCount('drain')).toBe(0)
  })
})
