import { createServer } from 'node:http'
import { once } from 'node:events'
import { WebSocketServer } from 'ws'
import { expect, it } from 'vitest'
import { Client } from '../../../test-support/session-client'

it('captures a frame delivered in the same packet as the WebSocket handshake', async () => {
  const server = createServer()
  const sockets = new WebSocketServer({ noServer: true })
  const frame = { type: 'session:activity', promptReady: true }
  server.on('upgrade', (request, socket, head) => {
    // Объединяем handshake и первый frame намеренно: задержка между ними
    // не должна быть условием корректности тестового клиента.
    socket.cork()
    sockets.handleUpgrade(request, socket, head, (ws) => ws.send(JSON.stringify(frame)))
    socket.uncork()
  })
  const listening = once(server, 'listening')
  server.listen(0, '127.0.0.1')
  await listening
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected a TCP port')
    const client = await Client.open(address.port)
    expect(client.frames).toEqual([frame])
  } finally {
    await Client.closeAll()
    await new Promise<void>((resolve, reject) => sockets.close((error) => (error ? reject(error) : resolve())))
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  }
})
