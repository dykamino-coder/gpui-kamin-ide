import { enqueueState, flushStateWrites } from '../../state-writer.js'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { WorkspaceDrafts } from '../../draft-state.js'

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeweb-drafts-'))
  t.after(() => {
    assert.equal(path.dirname(root), fs.realpathSync(os.tmpdir()))
    assert.ok(path.basename(root).startsWith('bridgeweb-drafts-'))
    fs.rmSync(root, { recursive: true })
  })
  const store = (workspace = '/workspace', server = 'ws://fixture', token = 'synthetic-draft-secret') => new WorkspaceDrafts(root, workspace, server, token)
  const directory = store().directory
  /** The file of one chat's draft. */
  const chat = (id: string) => path.join(directory, createHash('sha256').update(id).digest('hex') + '.json')
  return { store, chat }
}
const empty = { text: '', attachments: [] }
const draft = { text: 'несохранённый текст', attachments: [{ path: '/workspace/proof.txt', name: 'proof.txt', ext: 'txt' }] }

test('an update queued before a move cannot write its newly discovered source without owning it', async t => {
  const { store, chat } = fixture(t)
  const host = store()
  await host.update('from', 0, { text: 'old' })
  let entered!: () => void, resume!: () => void, ready!: () => void
  const started = new Promise<void>(resolve => { entered = resolve })
  const blocked = new Promise<void>(resolve => { resume = resolve })
  const target = new Promise<void>(resolve => { ready = resolve })
  const gate = enqueueState(chat('to'), () => target)
  const rename = fs.promises.rename
  let held = false
  t.mock.method(fs.promises, 'rename', async (...args: Parameters<typeof rename>) => {
    if (!held && args[1] === chat('from')) {
      held = true
      entered()
      await blocked
    }
    return rename(...args)
  })
  const first = host.update('from', 1, { text: 'first' })
  await started
  const second = host.update('to', 1, { text: 'second' })
  const turn = host.busy('to')
  const moving = host.move('from', 'to')
  ready()
  try { await turn } finally { resume() }
  await Promise.all([gate, moving])
  assert.equal((await first).accepted, true)
  assert.equal((await second).accepted, false)
  assert.equal(store().get('to').value.text, 'first')
})

test('binding the last active draft needs no spare slot or second copy of its bytes', async t => {
  const { store } = fixture(t)
  const host = store()
  for (let i = 0; i < 127; i++) await host.update(`tab-${i}`, 0, draft)
  await host.update('temporary', 0, draft)
  await host.move('temporary', 'lasting')
  assert.deepEqual(host.get('lasting').value, draft)
  assert.deepEqual(store().get('lasting').value, draft)
})

test('cleared revisions still reject stale writes without consuming active slots', async t => {
  const { store } = fixture(t)
  const host = store()
  for (let i = 0; i < 128; i++) {
    await host.update(`sent-${i}`, 0, draft)
    await host.update(`sent-${i}`, 1, empty)
  }
  assert.equal((await host.update('fresh', 0, draft)).accepted, true)
  const reopened = store()
  assert.equal((await reopened.update('sent-1', 1, draft)).accepted, false)
  assert.deepEqual(reopened.get('fresh').value, draft)
})

test('an interrupted transfer completes on restart without charging both copies', async t => {
  const { store, chat } = fixture(t)
  const host = store()
  await host.update('before', 0, draft)
  const remove = fs.promises.rm
  const fail = t.mock.method(fs.promises, 'rm', async (...args: Parameters<typeof remove>) => {
    if (args[0] === chat('before')) throw new Error('interrupted')
    return remove(...args)
  })
  await assert.rejects(() => host.move('before', 'after'), /interrupted/)
  fail.mock.restore()
  const reopened = store()
  await flushStateWrites()
  assert.deepEqual(reopened.get('after').value, draft)
  assert.equal(reopened.get('before').revision, 0)
})
