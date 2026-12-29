import { endProcessTreeSync } from '@kamin/bridge-host/process-tree'
import assert from 'node:assert/strict'
import { once, EventEmitter } from 'node:events'
import fs from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { TestContext } from 'node:test'
import { WebSocket, WebSocketServer } from 'ws'
import { startRuntimeProcess } from './runtime-process.js'
import { waitFrame as waitProtocolFrame } from './runtime-protocol.js'

export async function waitFrame(...args: Parameters<typeof waitProtocolFrame>) {
  const location = new Error('Restart fixture frame did not arrive')
  try { return await waitProtocolFrame(...args) } catch { throw location }
}

export async function restartFixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeweb-restart-'))
  const home = path.join(root, 'home'), tmp = path.join(root, 'tmp')
  fs.mkdirSync(home); fs.mkdirSync(tmp)
  const cleanup: Array<() => void | Promise<void>> = []
  t.after(async () => {
    for (const close of cleanup.reverse()) await close()
    assert.equal(path.dirname(root), fs.realpathSync(os.tmpdir()))
    assert.ok(path.basename(root).startsWith('bridgeweb-restart-'))
    // Windows can briefly retain the working directory after child exit.
    fs.rmSync(root, { recursive: true, maxRetries: 3 })
  })
  const http = createServer((req, res) => { req.resume(); res.end('{"ok":true}') })
  const upstream = new WebSocketServer({ server: http })
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve))
  const upstreamUrl = `ws://127.0.0.1:${(http.address() as { port: number }).port}`
  const sockets = new Map<string, WebSocket>()
  const upstreamFrames: any[] = [], upstreamEvents = new EventEmitter()
  upstream.on('connection', socket => socket.on('message', raw => {
    const frame = JSON.parse(raw.toString())
    upstreamFrames.push(frame); upstreamEvents.emit('frame')
    if (frame.type === 'session:create') upstreamEvents.emit('create', socket)
    if (frame.type !== 'session:resume') return
    sockets.set(frame.conversationId, socket)
    socket.send(JSON.stringify({ type: 'session:created', sessionId: frame.conversationId, engine: frame.engine, model: frame.model }))
    socket.send(JSON.stringify({ type: 'session:conversation-id', conversationId: frame.conversationId }))
  }))
  cleanup.push(async () => {
    for (const socket of upstream.clients) socket.terminate()
    await new Promise<void>(resolve => upstream.close(() => resolve()))
    await new Promise<void>(resolve => http.close(() => resolve()))
  })
  async function boot() {
    const runtime = await startRuntimeProcess(root, tmp, home, upstreamUrl, cleanup)
    const login = await fetch(runtime.ready.origin + '/auth/login', { method: 'POST',
      headers: { Origin: runtime.ready.origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'synthetic-workspace-token' }) })
    const socket = new WebSocket(runtime.ready.origin.replace('http:', 'ws:') + '/bridge',
      { headers: { Origin: runtime.ready.origin, Cookie: login.headers.get('set-cookie')!.split(';')[0] } })
    const frames: any[] = [], events = new EventEmitter()
    socket.on('message', raw => { frames.push(JSON.parse(raw.toString())); events.emit('frame') })
    await once(socket, 'open')
    cleanup.push(() => socket.terminate())
    let id = 0
    return { frames, events, socket, child: runtime.child,
      send(channel: string, ...args: unknown[]) { socket.send(JSON.stringify({ kind: 'send', channel, args })) },
      async invoke(channel: string, ...args: unknown[]) {
        const requestId = ++id
        socket.send(JSON.stringify({ kind: 'invoke', id: requestId, generation: 'restart', channel, args }))
        const reply = await waitFrame(frames, events, f => f.kind === 'invoke-reply' && f.id === requestId)
        assert.equal(reply.ok, true, channel)
        return reply.result
      }, async stop(crash = false) {
        if (!crash) {
          socket.close()
          runtime.child.send('shutdown')
        } else if (process.platform === 'win32') endProcessTreeSync(runtime.child.pid)
        else runtime.child.kill('SIGKILL')
        await runtime.exited
      } }
  }
  async function todo(sessionId: string, requestId: string, todos?: unknown[]) {
    const peer = sockets.get(sessionId)!
    peer.send(JSON.stringify({ type: 'mcp:call', requestId, toolName: todos ? 'TodoWrite' : 'TodoList', input: { todos } }))
    const answer = await waitFrame(upstreamFrames, upstreamEvents, f => f.requestId === requestId &&
      (f.type === 'mcp:response' || f.type === 'mcp:denied'))
    peer.send(JSON.stringify({ type: 'mcp:result-ack', requestId, sessionId, accepted: true }))
    assert.equal(answer.type, 'mcp:response')
    assert.ok(!answer.result.isError)
    return answer.result.content[0].text
  }
  return { boot, todo, root, sockets, upstreamFrames, upstreamEvents }
}
