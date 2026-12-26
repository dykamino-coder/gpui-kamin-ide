import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { freePort, sandbox } from './fixtures/headless-sandbox.js'

const here = fileURLToPath(new URL('.', import.meta.url))
// The client's own type check covers the example; this package resolves its imports another way.
const example = '../../packages/browser-client/examples/install-extension.ts'

test('two programs with one sign-in install, change and remove extensions of a host at once', async t => {
  const { connect, installExtension } = await import(example)
  const box = await sandbox(t)
  const port = await freePort()
  const child = fork(path.join(here, 'fixtures/headless-child.cjs'), [box.root, box.upstreamUrl, String(port)],
    { cwd: box.tmp, execArgv: [], stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: box.env })
  child.stdout!.resume(); child.stderr!.resume()
  box.stop(child)
  await once(child, 'message', { signal: AbortSignal.timeout(15_000) })
  const origin = `http://127.0.0.1:${port}`
  const [first, second] = await Promise.all([connect(origin, 'synthetic-studio-assertion'), connect(origin, 'synthetic-studio-assertion')])
  t.after(() => { first.disconnect(); second.disconnect() })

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
  const ids = async (client: any) => (await client.extensions.list()).items.map(({ id }: { id: string }) => id).sort()
  const all = ['plugin/lint@local', 'plugin/lint@local/agent/judge', 'skill/tidy']
  assert.deepEqual(await ids(first), all)
  assert.deepEqual(await ids(second), all)
  assert.ok(changes.length > 0)
  const own = path.join(box.root, 'home/.kbridge/skills/tidy')
  assert.equal(fs.readFileSync(path.join(own, 'scripts/run.sh'), 'utf8'), '#!/bin/sh\necho done\n')

  await assert.rejects(installExtension(second, given('tidy')), { code: 'EXTENSION_EXISTS' })
  assert.equal((await first.extensions.disable('skill/tidy')).item?.enabled, false)
  assert.equal((await installExtension(second, given('tidy'), true)).item?.enabled, false)
  await assert.rejects(first.extensions.install({ zip: new Blob(['not a zip']) }), /cannot be read/)
  assert.equal((await second.extensions.remove('plugin/lint@local')).item, null)
  assert.equal((await first.extensions.remove('skill/tidy')).item, null)
  assert.deepEqual(await ids(second), [])
  assert.equal(fs.existsSync(own), false)
  assert.deepEqual(fs.readdirSync(path.join(box.root, 'home/.kbridge/.received')), [])
})
