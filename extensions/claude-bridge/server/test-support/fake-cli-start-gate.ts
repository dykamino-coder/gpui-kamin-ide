import { once } from 'node:events'
import { createServer, type Socket } from 'node:net'

/** Тест сам разрешает старт CLI после подтверждения подключения к шлюзу. */
export async function fakeCliStartGate() {
  const sockets = new Set<Socket>()
  const waiting: Socket[] = []
  const readers: Array<(socket: Socket) => void> = []
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    const reader = readers.shift()
    if (reader) reader(socket)
    else waiting.push(socket)
  })
  const listening = once(server, 'listening')
  server.listen(0, '127.0.0.1')
  await listening
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing fake CLI gate address')
  return {
    port: String(address.port),
    async next(): Promise<() => void> {
      const socket = waiting.shift() ?? (await new Promise<Socket>((resolve) => readers.push(resolve)))
      return () => socket.end('ready\n')
    },
    async close(): Promise<void> {
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
    },
  }
}
