import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import fs from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { TestContext } from 'node:test'
import { WebSocket, WebSocketServer } from 'ws'
import { retryHeld } from '@kamin/bridge-client/node'

/** The folders of one workspace host and the Bridge server it connects to. The
 *  server answers every request with `{"ok":true}`; what it says on a socket is
 *  the test's own. All of it goes when the test ends, the last made first. */
export async function runtimeHost(t: TestContext, name: string) {
  const temporary = fs.realpathSync(os.tmpdir())
  const root = fs.mkdtempSync(path.join(temporary, `bridgeweb-${name}-`))
  const home = path.join(root, 'home'), tmp = path.join(root, 'tmp')
  for (const directory of [home, tmp]) fs.mkdirSync(directory)
  const cleanup: Array<() => void | Promise<void>> = []
  t.after(async () => {
    for (const close of cleanup.reverse()) await close()
    assert.equal(path.dirname(root), temporary)
    await retryHeld(() => fs.promises.rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }))
  })
  const http = createServer((request, response) => {
    request.resume()
    response.setHeader('Content-Type', 'application/json')
    response.end('{"ok":true}')
  })
  const upstream = new WebSocketServer({ server: http })
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve))
  cleanup.push(async () => {
    for (const socket of upstream.clients) socket.terminate()
    await new Promise<void>(resolve => upstream.close(() => resolve()))
    await new Promise<void>(resolve => http.close(() => resolve()))
  })
  return { root, home, tmp, cleanup, upstream, upstreamUrl: `ws://127.0.0.1:${(http.address() as { port: number }).port}` }
}

/** What a signed-in page sends with its requests. */
export async function signIn(origin: string): Promise<{ Origin: string; Cookie: string }> {
  const login = await fetch(`${origin}/auth/login`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: 'synthetic-workspace-token' }) })
  assert.equal(login.status, 200)
  return { Origin: origin, Cookie: login.headers.get('set-cookie')!.split(';')[0] }
}

/** A page's socket to its host, and the frames that came over it. */
export async function openPage(headers: { Origin: string; Cookie: string }, cleanup: Array<() => void | Promise<void>>) {
  const page = new WebSocket(headers.Origin.replace('http:', 'ws:') + '/bridge', { headers })
  cleanup.push(() => page.terminate())
  const frames: any[] = [], events = new EventEmitter()
  page.on('message', raw => { frames.push(JSON.parse(raw.toString())); events.emit('frame') })
  await once(page, 'open')
  return { page, frames, events }
}
