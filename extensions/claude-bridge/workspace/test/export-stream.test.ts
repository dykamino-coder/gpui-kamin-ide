import assert from 'node:assert/strict'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { WebSocket } from 'ws'
import { WorkspaceAuth } from '../src/auth.js'
import { flush } from '../src/browser-downloads.js'
import type { ClientView } from '../src/protocol.js'
import { startWorkspaceServer } from '../src/server.js'

test('exports are one-use, owned by the initiating login and removed on cancellation', async t => {
  const auth = new WorkspaceAuth('fixture-token', async () => ({ id: 'fixture' }))
  let client: ClientView | undefined
  const server = await startWorkspaceServer({ auth, port: 0, backend: {
    attach(view) { client = view; return { async receive() {}, dispose() {} } },
  } })
  t.after(() => server.close())
  const login = async () => auth.cookieHeader((await auth.login('fixture-token'))!, false).split(';')[0]!
  const owner = await login()
  const other = await login()
  assert.notEqual(owner, other)
  const socket = new WebSocket(server.origin.replace('http:', 'ws:') + '/bridge',
    { headers: { Origin: server.origin, Cookie: owner } })
  await once(socket, 'open')
  const offerExport = client?.offerExport
  assert.ok(offerExport)
  const name = 'тест 1.jsonl'
  let url = ''
  const request = (cookie: string) => fetch(url, { headers: { Cookie: cookie } })
  const stage = async (action: () => Promise<boolean>) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bridgeweb-export-test-'))
    await fs.writeFile(path.join(directory, name), 'текст 🚀')
    try {
      await flush({ downloads: [directory], offerExport, async effect(operation, payload) {
        assert.equal(operation, 'download')
        const data = payload as { name: string; ticket: string }
        assert.equal(data.name, name)
        assert.deepEqual(Object.keys(data).sort(), ['name', 'ticket'])
        url = server.origin + '/bridge/export/' + data.ticket
        return action()
      } }, true)
    } finally {
      await assert.rejects(fs.stat(directory), { code: 'ENOENT' })
    }
  }
  await assert.rejects(stage(async () => false), /not accepted/)
  assert.equal((await request(owner)).status, 404)
  let received: Promise<Response> | undefined
  await stage(async () => {
    assert.equal((await request('')).status, 403)
    assert.equal((await request(other)).status, 404)
    received = request(owner)
    return true
  })
  const response = await received!
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.match(response.headers.get('content-disposition')!, /attachment/)
  assert.equal(await response.text(), 'текст 🚀')
  assert.equal((await request(owner)).status, 404)
  socket.close()
})
