import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { freePort, sandbox } from './fixtures/headless-sandbox.js'
import type { SyncUserData } from '@kamin/bridge-contracts/sync-types'
import type { ExtensionItem } from '@kamin/bridge-contracts/extension-item'
import { deadline } from './fixtures/external-mcp.js'

const here = fileURLToPath(new URL('.', import.meta.url))
// The client's own type check covers the example; this package resolves its imports another way.
const example = '../../packages/browser-client/examples/install-extension.ts'

async function clients(box: Awaited<ReturnType<typeof sandbox>>) {
  const { connect, installExtension } = await import(example)
  const port = await freePort()
  const child = fork(path.join(here, 'fixtures/headless-child.cjs'), [box.root, box.upstreamUrl, String(port)],
    { cwd: box.tmp, execArgv: [], stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: box.env })
  child.stdout!.resume(); child.stderr!.resume()
  box.stop(child)
  await once(child, 'message', { signal: AbortSignal.timeout(15_000) })
  const origin = `http://127.0.0.1:${port}`
  const [first, second] = await Promise.all([connect(origin, 'synthetic-studio-assertion'), connect(origin, 'synthetic-studio-assertion')])
  box.cleanup.push(() => { first.disconnect(); second.disconnect() })

  const lookup = async (id: string): Promise<ExtensionItem | undefined> =>
    (await second.extensions.list()).items.find((item: ExtensionItem) => item.id === id)
  return { first, second, installExtension, lookup }
}

test('two programs with one sign-in install, change and remove extensions of a host at once', async t => {
  let accepted: SyncUserData | undefined
  function home() {
    assert.ok(accepted, 'Expected a home upload')
    return accepted
  }
  let refuse = false
  const box = await sandbox(t, data => {
    if (refuse) return false
    accepted = data
    return true
  })
  const { first, second, installExtension, lookup } = await clients(box)
  const put = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(box.root, 'given', file)), { recursive: true })
    fs.writeFileSync(path.join(box.root, 'given', file), text)
  }
  put('tidy/SKILL.md', '---\nname: tidy\ndescription: Cleans\n---\nClean the folder')
  put('tidy/scripts/run.sh', '#!/bin/sh\necho done\n')
  put('lint/.claude-plugin/plugin.json', JSON.stringify({ name: 'lint', version: '1.0.0' }))
  put('lint/agents/judge.md', 'Judges')
  const given = (name: string) => path.join(box.root, 'given', name)
  const changes: string[] = []
  await second.extensions.list()
  second.extensions.onChanged((version: string) => changes.push(version))

  const [skill, plugin] = await Promise.all([installExtension(first, given('tidy')), installExtension(second, given('lint'))])
  assert.equal(skill.item?.id, 'skill/tidy')
  assert.equal(plugin.item?.id, 'plugin/lint@local')
  assert.equal(skill.server.state, 'accepted')
  assert.equal(plugin.server.state, 'accepted')
  assert.match(home().skills['tidy/SKILL.md']!, /Clean the folder/)
  assert.match(home().plugins['lint@local']!.agents['judge.md']!, /^Judges\b/)
  const ids = async (client: any) => (await client.extensions.list()).items.map(({ id }: { id: string }) => id).sort()
  const all = ['plugin/lint@local', 'plugin/lint@local/agent/judge', 'skill/tidy']
  assert.deepEqual(await ids(first), all)
  assert.deepEqual(await ids(second), all)
  assert.ok(changes.length > 0)
  const own = path.join(box.root, 'home/.kbridge/skills/tidy')
  assert.equal(fs.readFileSync(path.join(own, 'scripts/run.sh'), 'utf8'), '#!/bin/sh\necho done\n')

  await assert.rejects(installExtension(second, given('tidy')), { code: 'EXTENSION_EXISTS' })
  assert.equal((await first.extensions.disable('skill/tidy')).item?.enabled, false)
  assert.equal(home().skills['tidy/SKILL.md'], undefined)
  put('tidy/SKILL.md', '---\nname: tidy\ndescription: New\n---\nClean again')
  assert.equal((await installExtension(second, given('tidy'), true)).item?.enabled, false)
  refuse = true
  const refused = await first.extensions.enable('skill/tidy')
  assert.equal(refused.server.state, 'failed')
  assert.match(refused.server.reason, /403/)
  assert.equal((await lookup('skill/tidy'))?.enabled, true)
  assert.equal(home().skills['tidy/SKILL.md'], undefined)
  refuse = false
  await first.extensions.disable('plugin/lint@local')
  assert.equal(home().plugins['lint@local'], undefined)
  assert.equal((await lookup('plugin/lint@local'))?.enabled, false)
  assert.match(home().skills['tidy/SKILL.md']!, /Clean again/)
  assert.equal((await first.extensions.enable('plugin/lint@local')).server.state, 'accepted')
  put('lint/agents/judge.md', 'Updated')
  assert.equal((await installExtension(first, given('lint'), true)).server.state, 'accepted')
  assert.match(home().plugins['lint@local']!.agents['judge.md']!, /^Updated\b/)
  await assert.rejects(first.extensions.install({ zip: new Blob(['not a zip']) }), /cannot be read/)
  assert.equal((await second.extensions.remove('plugin/lint@local')).item, null)
  assert.equal((await first.extensions.remove('skill/tidy')).item, null)
  assert.deepEqual(await ids(second), [])
  assert.deepEqual(home().plugins, {})
  assert.deepEqual(home().skills, {})
  assert.equal(fs.existsSync(own), false)
  assert.deepEqual(fs.readdirSync(path.join(box.root, 'home/.kbridge/.received')), [])
})

test('a second client uses a replaced connector through a chat on the same host', async t => {
  const box = await sandbox(t)
  const fixture = './fixtures/browser-mcp.mjs'
  const { browserMcp } = await import(fixture)
  const peer = await browserMcp({ defer: (close: () => Promise<void>) => box.cleanup.push(close) }, box.root, 'local')
  const { first, second, lookup } = await clients(box)
  const id = 'connector/probe'
  const failed = await first.extensions.install({ connector: { name: 'probe', type: 'stdio', command: path.join(box.root, 'missing') } })
  assert.equal(failed.item?.state, 'error')
  assert.equal((await lookup(id))?.problems[0]?.code, 'failed')
  const installed = await first.extensions.install({ connector: { name: 'probe', type: 'http', url: peer.url } }, { replace: true })
  assert.equal(installed.server.state, 'not-needed')
  assert.equal(installed.item?.state, 'connected')
  assert.deepEqual((await lookup(id))?.tools, ['fixture_record', 'fixture_second'])
  await first.extensions.disable(id)
  assert.equal((await lookup(id))?.enabled, false)
  await first.extensions.enable(id)
  assert.equal((await lookup(id))?.state, 'connected')

  // A chat on the upstream server invokes the installed tool through the host.
  const reply = new Promise((resolve, reject) => box.upstream.once('connection', socket => {
    socket.on('message', raw => {
      const frame = JSON.parse(raw.toString())
      if (frame.type === 'session:create') {
        socket.send(JSON.stringify({ type: 'session:created', sessionId: 'extensions' }))
        socket.send(JSON.stringify({ type: 'mcp:call', requestId: 'probe', toolName: 'fixture_record', input: { nonce: 'roundtrip' } }))
      }
      if (frame.type === 'mcp:denied' && frame.requestId === 'probe') reject(new Error('Tool was denied'))
      if (frame.type === 'mcp:response' && frame.requestId === 'probe') {
        socket.send(JSON.stringify({ type: 'mcp:result-ack', sessionId: 'extensions', requestId: 'probe', accepted: true }))
        resolve(frame.result?.content)
      }
    })
  }))
  await second.createTab()
  assert.deepEqual(await deadline(reply, 'Missing MCP response'), [{ type: 'text', text: 'local:roundtrip' }])
  await first.extensions.remove(id)
  assert.equal(await lookup(id), undefined)
})
