import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { WorkspaceDrafts } from '../../packages/host/draft-state.js'
import { SkippedProjects, WorkspaceSessionState } from '../src/session-state.js'

test('one failed draft transfer keeps its source and does not block other sessions', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeweb-transfer-'))
  t.after(() => {
    assert.equal(path.dirname(root), fs.realpathSync(os.tmpdir()))
    assert.ok(path.basename(root).startsWith('bridgeweb-transfer-'))
    fs.rmSync(root, { recursive: true })
  })
  const args = [root, root, 'ws://fixture', 'synthetic'] as const
  const store = new WorkspaceSessionState(...args)
  const drafts = new WorkspaceDrafts(...args)
  const skipped = new SkippedProjects()
  const old = { id: 'old', label: '#1', cwd: root, conversationId: 'conversation', createdAt: new Date().toISOString() }
  skipped.remember(old)
  await drafts.update(old.id, 0, { text: 'keep this', attachments: [] })
  const warn = t.mock.method(console, 'warn', () => {})
  for (const id of ['new', 'another']) {
    const tabs = await skipped.reconcile([{ ...old, id: 'resumed' }, { ...old, id, conversationId: id }],
      async () => { throw new Error('transfer failed') })
    await store.save(tabs, id)
    await drafts.prune(tabs.map(tab => tab.id))
    const restored = new WorkspaceSessionState(...args).load()
    assert.deepEqual(restored.tabs.map(tab => tab.id).sort(), [old.id, 'resumed', id].sort())
    assert.equal(new WorkspaceDrafts(...args).get(old.id).value.text, 'keep this')
  }
  assert.equal(warn.mock.callCount(), 1)
})
