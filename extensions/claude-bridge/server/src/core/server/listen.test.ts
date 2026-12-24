import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { listen } from './listen'

const servers: http.Server[] = []
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    server.close()
  }
})

async function occupied(): Promise<number> {
  const server = http.createServer()
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return (server.address() as AddressInfo).port
}

const upgradeStatus = async (port: number) => {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/session`)
  socket.on('error', () => {})
  const [, response] = (await once(socket, 'unexpected-response')) as [unknown, http.IncomingMessage]
  return response.statusCode
}

it('answers "starting" until the application is ready, then serves it on the same port', async () => {
  const { server, ready } = await listen(0, '127.0.0.1')
  servers.push(server)
  const { port } = server.address() as AddressInfo
  const early = await fetch(`http://127.0.0.1:${port}/health`)
  expect(early.status).toBe(503)
  expect(early.headers.get('retry-after')).toBe('5')
  expect(await early.json()).toEqual({ status: 'starting' })
  expect(await upgradeStatus(port)).toBe(503)

  server.on('upgrade', (_request, socket) => socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n'))
  ready((request) => new Response(new URL(request.url).pathname))
  expect(await (await fetch(`http://127.0.0.1:${port}/health`)).text()).toBe('/health')
  // Only the application's own upgrade handler is left.
  expect(await upgradeStatus(port)).toBe(404)
})

it('names a taken port as the reason', async () => {
  const port = await occupied()
  await expect(listen(port, '127.0.0.1')).rejects.toThrow(
    `Cannot listen on 127.0.0.1:${port}: the port is taken by another program`,
  )
})

it('ends the process when the port is taken, before it opens the database', async () => {
  const port = await occupied()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-taken-port-'))
  const file = (name: string) => fileURLToPath(new URL(`../../../${name}`, import.meta.url))
  const child = spawn(
    process.execPath,
    [
      file('node_modules/tsx/dist/cli.mjs'),
      '--tsconfig',
      file('tsconfig.json'),
      file('bin/claude-bridge.ts'),
      ...['--host', '127.0.0.1', '--port', String(port)],
    ],
    { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
  )
  let output = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => (output += data))
  try {
    const [code] = await once(child, 'close')
    expect(code).toBe(1)
    expect(output).toContain(`Startup failed: Cannot listen on 127.0.0.1:${port}: the port is taken`)
    expect(output).not.toContain('Server running')
    expect(fs.existsSync(path.join(root, 'data'))).toBe(false)
  } finally {
    child.kill()
    fs.rmSync(root, { recursive: true, force: true })
  }
}, 60_000)
