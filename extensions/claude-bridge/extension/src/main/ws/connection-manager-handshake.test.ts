import { once } from 'node:events'
import { createServer } from 'node:http'
import type { Socket } from 'node:net'
import { expect, it, vi } from 'vitest'
import { WebSocketServer } from 'ws'
import { manager } from './connection-test-manager'

vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('@kamin/bridge-host/main/mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('@kamin/bridge-host/main/mcp/executor', () => ({ executeTool: vi.fn() }))
vi.mock('@kamin/bridge-host/main/mcp/tools/shell-prewarm', () => ({ prewarmShellTools: vi.fn() }))

// This peer is a server without the liveness probe: it ignores session:ping.
function keepFrame(frames: unknown[], bytes: { toString(): string }): void {
  const frame = JSON.parse(bytes.toString())
  if (frame.type !== 'session:ping') frames.push(frame)
}

it('retries a silent loopback upgrade and resumes the same chat exactly once', async () => {
  const http = createServer()
  const ws = new WebSocketServer({ noServer: true })
  const sockets = new Set<Socket>()
  const frames: Array<{ type: string; conversationId?: string }> = []
  let upgrades = 0
  http.on('connection', socket => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  http.on('upgrade', (req, socket, head) => {
    // A stale WSL port relay accepts TCP but never answers the WebSocket upgrade.
    if (++upgrades === 1) return
    ws.handleUpgrade(req, socket, head, peer => {
      peer.on('message', bytes => keepFrame(frames, bytes))
    })
  })
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  try {
    const address = http.address()
    if (!address || typeof address === 'string') throw new Error('missing loopback listener')
    const { m } = manager({ serverUrl: `http://localhost:${address.port}` })
    m.connect()
    try {
      await vi.waitFor(() => expect(frames.length).toBeGreaterThan(0), { timeout: 8000 })
      expect(upgrades).toBe(2)
      expect(frames.map(({ type, conversationId }) => [type, conversationId])).toEqual([
        ['session:resume', '00000000-0000-4000-8000-000000000001'],
      ])
    } finally {
      m.disconnect()
    }
  } finally {
    for (const socket of sockets) socket.destroy()
    ws.close()
    http.close()
  }
}, 12000)

it.each(['127.0.0.1', 'localhost'])('accepts a healthy %s server taking five seconds to upgrade', async host => {
  const http = createServer((_request, response) => {
    timers.push(setTimeout(() => response.end('alive'), 5000))
  })
  const ws = new WebSocketServer({ noServer: true })
  const sockets = new Set<Socket>()
  const frames: unknown[] = []
  const timers: ReturnType<typeof setTimeout>[] = []
  http.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)) })
  http.on('upgrade', (request, socket, head) => {
    timers.push(setTimeout(() => {
      if (!socket.destroyed) ws.handleUpgrade(request, socket, head, peer => {
        peer.on('message', bytes => keepFrame(frames, bytes))
      })
    }, 5000))
  })
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  try {
    const address = http.address()
    if (!address || typeof address === 'string') throw new Error('missing listener')
    const { m } = manager({ serverUrl: `http://${host}:${address.port}` })
    m.connect()
    try { await vi.waitFor(() => expect(frames).toHaveLength(1), { timeout: 6500 }) }
    finally { m.disconnect() }
  } finally {
    timers.forEach(clearTimeout)
    for (const socket of sockets) socket.destroy()
    ws.close()
    http.close()
  }
}, 9000)
