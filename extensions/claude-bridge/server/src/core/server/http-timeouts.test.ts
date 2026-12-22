import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, expect, it } from 'vitest'
import { IDLE_CONNECTION_MS, setHttpTimeouts } from './http-timeouts'

const servers: http.Server[] = []
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    server.close()
  }
})

async function listen(handler: http.RequestListener): Promise<{ server: http.Server; port: number }> {
  const server = http.createServer(handler)
  servers.push(server)
  setHttpTimeouts(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { server, port: (server.address() as AddressInfo).port }
}

const post = (port: number, agent: http.Agent) =>
  new Promise<void>((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, agent, method: 'POST' }, (response) => {
      response.resume()
      response.on('end', resolve)
    })
    request.on('error', reject)
    request.end('x')
  })

const connections = (server: http.Server) =>
  new Promise<number>((resolve, reject) =>
    server.getConnections((error, count) => (error ? reject(error) : resolve(count))),
  )

it('outlasts the 10 minutes a fetch pool keeps an idle connection, and is bounded', () => {
  expect(IDLE_CONNECTION_MS).toBeGreaterThan(600_000)
  expect(IDLE_CONNECTION_MS).toBeLessThanOrEqual(15 * 60_000)
})

it('closes a connection its caller left idle, but not one whose answer is still awaited', async () => {
  let answer = () => {}
  let first = true
  const { server, port } = await listen((request, response) => {
    request.resume()
    if (first) request.on('end', () => response.end('ok'))
    else answer = () => response.end('late')
    first = false
  })
  server.keepAliveTimeout = 50 // the same rule, sooner
  const agent = new http.Agent({ keepAlive: true })
  try {
    await post(port, agent)
    await expect.poll(() => connections(server), { timeout: 5000 }).toBe(0)
    const waiting = post(port, agent)
    await expect.poll(() => connections(server)).toBe(1)
    await new Promise((resolve) => setTimeout(resolve, 1500))
    expect(await connections(server)).toBe(1)
    answer()
    await waiting
  } finally {
    agent.destroy()
  }
})
