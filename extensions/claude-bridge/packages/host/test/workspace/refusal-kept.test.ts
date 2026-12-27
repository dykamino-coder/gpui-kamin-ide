// A refused message is never dropped. When the input cannot take it back
// (together with what it holds it exceeds a draft), the input keeps its text,
// the host keeps the refused one whole, and every view is told so it can offer
// it back. Before, the failure ended in a console warning and the text was gone.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { WorkspaceDrafts } from '../../draft-state.js'
import { WorkspaceRefusalRestores } from '../../refusal-restores.js'
import { MAX_DRAFT_BYTES, type WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'

test('a refusal the input cannot take is kept whole and announced, the input unchanged', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeweb-kept-'))
  t.after(() => fs.rmSync(root, { recursive: true }))
  const drafts = new WorkspaceDrafts(root, '/workspace', 'ws://fixture', 'synthetic-kept-secret')
  const typed = 'x'.repeat(MAX_DRAFT_BYTES - 1024)
  await drafts.update('tab', 0, { text: typed, attachments: [] })
  const refused: WorkspaceDraft = { text: 'y'.repeat(4 * 1024 * 1024), attachments: [] }
  const kept: unknown[][] = []
  const notices: unknown[][] = []
  const warn = t.mock.method(console, 'warn', () => {})
  const restores = new WorkspaceRefusalRestores(drafts, () => ({ draft: refused, unrestored: [] }),
    () => assert.fail('the draft did not change'), () => {},
    { keep: (...args: unknown[]) => { kept.push(args) }, notice: (...args: unknown[]) => { notices.push(args) } })
  await restores.observe({ kind: 'event', channel: 'session:submission',
    args: ['tab', { id: 'big', state: 'cancelled', rejected: true, warning: 'Blocked by a hook' }] })
  assert.equal(drafts.get('tab').value.text, typed)
  assert.deepEqual(kept, [['tab', 'big', refused]])
  assert.equal(notices.length, 1)
  const [tab, update] = notices[0] as [string, Record<string, any>]
  assert.equal(tab, 'tab')
  assert.deepEqual({ id: update.id, rejected: update.rejected, kept: update.kept },
    { id: 'big', rejected: true, kept: { bytes: refused.text.length } })
  assert.match(update.warning, /^Blocked by a hook\. The refused message \(4\.0 MB\) was not put back into the input: .* It is kept: press Put back to add it in front, or Discard\./)
  assert.equal(JSON.stringify(update).length < 1024, true, 'the notice does not carry the text')
  assert.equal(warn.mock.callCount(), 0, 'nothing is swallowed into a console warning')
})

test('resolution survives a failed write and disconnected view without a second return', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeweb-resolve-'))
  t.after(() => fs.rmSync(root, { recursive: true }))
  const drafts = new WorkspaceDrafts(root, '/workspace', 'ws://fixture', 'synthetic')
  const refused: WorkspaceDraft = { text: 'first', attachments: [] }
  const pending = new Map([['a', refused], ['b', refused]])
  const resolved: unknown[] = []
  const warn = t.mock.method(console, 'warn', () => {})
  const restores = new WorkspaceRefusalRestores(drafts, (_, id) => {
    const draft = pending.get(id)
    pending.delete(id)
    return draft ? { draft, unrestored: [] } : undefined
  }, () => { throw new Error('view closed') }, undefined, {
    keep: (_, id, draft) => { pending.set(id, draft) },
    notice: (_, update) => resolved.push(update.id),
  })
  const lock = t.mock.method(drafts, 'update', () => { throw new Error('disk full') })
  await assert.rejects(() => restores.resolve('tab', 'a', 'restore'), /disk full/)
  await assert.rejects(() => restores.resolve('tab', 'a', 'typo'), /Unknown/)
  assert.equal(pending.get('a'), refused)
  assert.deepEqual(resolved, [])
  lock.mock.restore()
  await drafts.update('tab', 0, { text: 'next', attachments: [] })
  assert.equal(await restores.resolve('tab', 'a', 'restore'), 'done')
  assert.equal(await restores.resolve('tab', 'a', 'restore'), 'missing')
  assert.equal(await restores.resolve('tab', 'b', 'discard'), 'done')
  assert.deepEqual(resolved, ['a', 'b'])
  assert.equal(pending.size, 0)
  assert.equal(warn.mock.callCount(), 1)
  assert.equal(drafts.get('tab').value.text, 'first\nnext')
})
