import assert from 'node:assert/strict'
import test from 'node:test'
import { command, endRunSessions, OwnedResources } from './resources.mjs'

test('cleanup ends only detached sessions owned by this exact disposable run and verifies removal', async () => {
  const origin = new URL('http://127.0.0.1:3462')
  const name = new OwnedResources('fixture').name
  const session = { userName: name, tokenId: 'ours', attached: false, id: 'test_1' }
  const foreign = { ...session, tokenId: 'another', id: 'other' }
  const calls = []
  let sessions = [foreign, session]
  const request = async (url, options) => {
    calls.push([options.method ?? 'GET', url.pathname])
    if (options.method === 'POST') {
      sessions = [foreign]
      return new Response(null, { status: 404 })
    }
    return Response.json({ sessions })
  }
  await endRunSessions(origin, name, 'ours', request)
  const root = '/api/dashboard/sessions'
  assert.deepEqual(calls, [['GET', root], ['POST', root + '/test_1/kill'], ['GET', root]])
  let checks = 0
  await endRunSessions(origin, name, 'ours', async (_url, { method }) => {
    if (method === 'POST') return Response.json({ ok: true })
    const rows = [[session], [{ ...session, state: 'exiting' }], []]
    return Response.json({ sessions: rows[checks++] })
  })
  assert.equal(checks, 3)
  checks = 0
  await endRunSessions(origin, name, 'ours', async (_url, { method }) => {
    assert.equal(method, undefined)
    return Response.json({ sessions: checks++ ? [] : [{ ...session, state: 'exiting', attached: true }] })
  })
  assert.equal(checks, 2)
  for (const patch of [{ attached: true }, { attached: undefined }, { userName: 'other' }, { userName: 'other', state: 'exiting' }, { id: '../other' }]) {
    calls.length = 0
    sessions = [session, { ...session, ...patch }]
    await assert.rejects(endRunSessions(origin, name, 'ours', request), { code: 'SESSION_CLEANUP_OWNER' })
    assert.deepEqual(calls, [['GET', root]])
  }
  await assert.rejects(endRunSessions(origin, name, 'ours', async () => Response.json({ sessions: [session] })),
    { code: 'SESSION_CLEANUP_REMAINING' })
})

test('an unresponsive client cannot stall cleanup, and a late close remains observable', async () => {
  const owned = new OwnedResources('fixture')
  let close
  owned.closed = new Promise(resolve => { close = resolve })
  assert.equal(await owned.waitForClient(5), false)
  owned.exitCode = 0
  close()
  assert.equal(await owned.waitForClient(), true)
})

test('command decodes UTF-8 across separate stdout writes', async () => {
  const output = await command(process.execPath, ['-e', `
    const bytes = Buffer.from('Я📎')
    process.stdout.write(bytes.subarray(0, 1))
    setTimeout(() => process.stdout.write(bytes.subarray(1)), 50)
  `])
  assert.equal(output, 'Я📎')
})

test('command limits actual output bytes even for multibyte text', async () => {
  const run = extra => command(process.execPath, ['-e',
    "process.stdout.write('Я'.repeat(2 * 1024 * 1024) + " + JSON.stringify(extra) + ")"])
  assert.equal((await run('')).length, 2 * 1024 * 1024)
  await assert.rejects(run('x'), { code: 'COMMAND_EXIT' })
})
