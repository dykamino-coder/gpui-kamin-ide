import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { WorkspaceSubmissionState } from '../../packages/host/submission-state.js'
import { workspaceScope } from '../../packages/host/workspace-credentials.js'
import { startupFailure } from '../src/startup-error.js'

function fixture(t: import('node:test').TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-downgrade-'))
  t.after(() => fs.rmSync(root, { recursive: true }))
  const server = 'ws://fixture.invalid', credential = 'synthetic'
  const scope = workspaceScope(root, server, credential)
  const legacy = path.join(root, 'workspace-submissions.json')
  const current = path.join(root, 'workspace-submissions-v2.json')
  const open = () => new WorkspaceSubmissionState(root, root, server, credential)
  return { root, server, credential, legacy, current, scope, open }
}

// The 1.1.8 reader accepts only triples, even in a journal with no open chats.
function read118(file: string) {
  const state = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(state.version, 1)
  for (const row of state.settled) assert.equal(row.length, 3)
  return state.settled
}

test('rollback reads the original journal and upgrade imports its receipts only once', async t => {
  const f = fixture(t)
  const id = ['tab', 'sent', 'a'.repeat(64)]
  const raw = JSON.stringify({ version: 1, scope: f.scope, submissions: [], consumedRows: [], settled: [id] })
  fs.writeFileSync(f.legacy, raw)
  const store = f.open()
  const imported = store.load()
  assert.deepEqual(imported.settled, [id])
  await store.save({ ...imported, settled: [['tab', 'sent', id[2]!, 'committed']] })
  assert.equal(fs.readFileSync(f.legacy, 'utf8'), raw)
  assert.deepEqual(read118(f.legacy), [id])
  assert.equal(f.open().load().settled?.[0]?.[3], 'committed')
  await store.save({ submissions: [], consumedRows: [] })
  assert.equal(f.open().load().settled, undefined)
})

for (const key of ['legacy', 'current'] as const) test('unsupported journal version names only the file and version: ' + key, t => {
  const f = fixture(t)
  const raw = JSON.stringify({ version: 99, scope: f.scope, text: 'private' })
  fs.writeFileSync(f[key], raw)
  assert.throws(() => f.open().load(), error => {
    assert.equal(startupFailure(error), 'Cannot read ' + path.basename(f[key]) + ': unsupported submission journal version 99')
    return true
  })
  assert.equal(fs.readFileSync(f[key], 'utf8'), raw)
})
