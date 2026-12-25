import { once } from 'node:events'
import net, { type Socket } from 'node:net'
import { expect, it } from 'vitest'
import { startTestProxy } from '../../../test-support/http-proxy.mjs'

it('closes CONNECT clients and their upstream sockets during teardown', async () => {
  const sockets = new Set<Socket>()
  const upstream = net.createServer((socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  const port = (upstream.address() as net.AddressInfo).port
  const proxy = await startTestProxy({ hosts: { 'model.test': `127.0.0.1:${port}` } })
  const client = net.connect(Number(new URL(proxy.url).port), '127.0.0.1')
  try {
    await once(client, 'connect')
    const connected = once(upstream, 'connection')
    const response = once(client, 'data')
    client.write('CONNECT model.test:443 HTTP/1.1\r\nHost: model.test:443\r\n\r\n')
    const [remote] = await connected
    expect(String((await response)[0])).toContain('200 Connection Established')
    const closed = Promise.all([once(client, 'close'), once(remote, 'close')])
    await proxy.close()
    await closed
    expect(sockets.size).toBe(0)
  } finally {
    client.destroy()
    for (const socket of sockets) socket.destroy()
    await proxy.close()
    await new Promise<void>((resolve) => upstream.close(() => resolve()))
  }
})
