// A workspace host of its own for one test: its project, home and storage, and a
// Bridge server that answers every request.
import { fixtureTemp } from './temp-env.js'
import { homeEnvironment } from '../../../packages/test-support/home-env.mjs'
import { endProcessTreeSync } from '@kamin/bridge-host/process-tree'
import assert from 'node:assert/strict'
import type { ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { TestContext } from 'node:test'
import { WebSocketServer } from 'ws'
import type { SyncUserData } from '@kamin/bridge-contracts/sync-types'

export async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve))
  const { port } = probe.address() as AddressInfo
  await new Promise(resolve => probe.close(resolve))
  return port
}

/** Temporary root/HOME and a synthetic Bridge server (token resolve + session socket). */
export async function sandbox(t: TestContext, acceptHome?: (data: SyncUserData) => boolean) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeweb-headless-'))
  const home = path.join(root, 'home'), tmp = path.join(root, 'tmp')
  fs.mkdirSync(home); fs.mkdirSync(tmp)
  const cleanup: Array<() => void | Promise<void>> = []
  t.after(async () => {
    for (const close of cleanup.reverse()) await close()
    assert.equal(path.dirname(root), fs.realpathSync(os.tmpdir()))
    assert.ok(path.basename(root).startsWith('bridgeweb-headless-'))
    fs.rmSync(root, { recursive: true, force: true })
  })
  const http: Server = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json')
    if (acceptHome && request.method === 'POST' && /^\/api\/sync\/[^/]+\/user$/.test(request.url ?? '')) {
      let body = ''
      for await (const chunk of request.setEncoding('utf8')) body += chunk
      if (!acceptHome(JSON.parse(body))) {
        response.writeHead(403)
        response.end('{"error":"fixture refused"}')
        return
      }
    } else request.resume()
    response.end(request.url === '/api/dashboard/tokens/resolve' ? '{"id":"synthetic-identity"}' : '{"ok":true}')
  })
  const upstream = new WebSocketServer({ server: http })
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve))
  cleanup.push(async () => {
    for (const socket of upstream.clients) socket.terminate()
    await new Promise<void>(resolve => upstream.close(() => resolve()))
    await new Promise<void>(resolve => http.close(() => resolve()))
  })
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec,
    ProgramFiles: process.env.ProgramFiles, ...homeEnvironment(home), ...fixtureTemp(tmp),
    KAMIN_CACHE_DIR: path.join(root, 'cache'), KAMIN_DISABLE_EXTERNAL_MCP: '1' }
  const stop = (child: ChildProcess) => cleanup.push(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      if (process.platform === 'win32') endProcessTreeSync(child.pid)
      else child.kill()
      await once(child, 'exit', { signal: AbortSignal.timeout(5000) })
    }
  })
  return { root, tmp, env, stop, cleanup, upstream, upstreamUrl: `ws://127.0.0.1:${(http.address() as AddressInfo).port}` }
}
