import assert from 'node:assert/strict'
import type { BridgeSocketLike } from '../src/index'

// A scripted socket peer: frames the client sends and frames the host pushes.
export function fakeHost() {
  const sockets: (BridgeSocketLike & {
    sent: any[]
    push(frame: unknown): void
    open(): void
    drop(code: number): void
  })[] = []
  const createSocket = (url: string) => {
    assert.equal(url, 'wss://studio.test/bridge')
    const socket = {
      readyState: 0,
      bufferedAmount: 0,
      sent: [] as any[],
      onopen: null as any,
      onclose: null as any,
      onmessage: null as any,
      onerror: null as any,
      send(text: string) {
        socket.sent.push(JSON.parse(text))
      },
      close() {
        socket.readyState = 3
      },
      open() {
        socket.readyState = 1
        socket.onopen?.({})
      },
      push(frame: unknown) {
        socket.onmessage?.({ data: JSON.stringify(frame) })
      },
      drop(code: number) {
        socket.readyState = 3
        socket.onclose?.({ code })
      },
    }
    sockets.push(socket as never)
    return socket as never
  }
  return { sockets, createSocket }
}
export const event = (channel: string, ...args: unknown[]) => ({ kind: 'event', channel, args })
export const options = (host: ReturnType<typeof fakeHost>) => ({
  origin: 'https://studio.test',
  createSocket: host.createSocket,
  fileViewIdentity: { get: () => undefined, set: () => {} },
})
