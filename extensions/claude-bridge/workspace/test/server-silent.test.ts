import assert from 'node:assert/strict'
import { once } from 'node:events'
import fs from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { WebSocket } from 'ws'
import { WorkspaceAuth } from '../src/auth.js'
import { loadCredentials } from '../src/credentials.js'
import { startWorkspaceServer } from '../src/server.js'

test('a Bridge server that is silent is no wrong token and no sign-out', async t => {
  let silent = true
  const auth = new WorkspaceAuth('fixture-token', async () => {
    if (silent) throw new Error('connect ECONNREFUSED')
    return { id: 'fixture-identity' }
  })
  const server = await startWorkspaceServer({ auth, backend: { attach: () => ({ async receive() {}, dispose() {} }) }, port: 0, revalidateMs: 20 })
  t.after(() => server.close())
  const login = () => fetch(`${server.origin}/auth/login`, {
    method: 'POST', headers: { Origin: server.origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'fixture-token' }),
  })
  const refused = await login()
  assert.equal(refused.status, 503)
  assert.deepEqual(await refused.json(), { error: 'The KBridge server does not answer' })

  silent = false
  const cookie = (await login()).headers.get('set-cookie')!.split(';')[0]
  const connect = () => new WebSocket(server.origin.replace('http:', 'ws:') + '/bridge', { headers: { Origin: server.origin, Cookie: cookie } })
  const open = connect()
  await once(open, 'open')
  silent = true
  assert.equal((await once(open, 'close'))[0], 1013, 'the page connects again by itself')
  assert.equal((await fetch(`${server.origin}/auth/session`, { headers: { Cookie: cookie } })).status, 503)

  silent = false
  const again = connect()
  await once(again, 'open')
  again.close()
})

test('a start names what is wrong with the address', async t => {
  const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeweb-names-'))
  t.after(() => fs.rmSync(storage, { recursive: true, force: true }))
  const other = createServer((_request, response) => { response.writeHead(404); response.end() })
  await new Promise<void>(resolve => other.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>(resolve => other.close(() => resolve())))
  await assert.rejects(loadCredentials(storage, `http://127.0.0.1:${(other.address() as AddressInfo).port}`, {}), /no KBridge server at BRIDGE_SERVER_URL/)
  await assert.rejects(loadCredentials(storage, 'ftp://127.0.0.1', {}), /has to start with http/)
  await assert.rejects(loadCredentials(storage, 'http://user:secret@127.0.0.1', {}), (error: Error) => /the address alone/.test(error.message) && !error.message.includes('secret'))
})
