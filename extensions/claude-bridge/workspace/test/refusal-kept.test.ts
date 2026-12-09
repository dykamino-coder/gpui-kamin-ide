// A refused message is never dropped. When the input cannot take it back
// (together with what it holds it exceeds a draft), the input keeps its text,
// the host keeps the refused one whole, and every view is told so it can offer
// it back. Before, the failure ended in a console warning and the text was gone.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { WorkspaceDrafts } from '../src/draft-state.js'
import { WorkspaceRefusalRestores } from '../src/refusal-restores.js'
import { MAX_DRAFT_BYTES, type WorkspaceDraft } from '../../webview/shared/workspace-draft.js'

test('a refusal the input cannot take is kept whole and announced, the input unchanged', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeweb-kept-'))
  t.after(() => fs.rmSync(root, { recursive: true }))
  const drafts = new WorkspaceDrafts(root, '/workspace', 'ws://fixture', 'synthetic-kept-secret')
  const typed = 'x'.repeat(MAX_DRAFT_BYTES - 1024)
  drafts.update('tab', 0, { text: typed, attachments: [] })
  const refused: WorkspaceDraft = { text: 'y'.repeat(4 * 1024 * 1024), attachments: [] }
  const kept: unknown[][] = []
  const notices: unknown[][] = []
  const warn = t.mock.method(console, 'warn', () => {})
  const restores = new WorkspaceRefusalRestores(drafts, () => ({ draft: refused, unrestored: [] }),
    () => assert.fail('the draft did not change'), () => {},
    { keep: (...args: unknown[]) => { kept.push(args) }, notice: (...args: unknown[]) => { notices.push(args) } })
  restores.observe({ kind: 'event', channel: 'session:submission',
    args: ['tab', { id: 'big', state: 'cancelled', rejected: true }] })
  assert.equal(drafts.get('tab').value.text, typed)
  assert.deepEqual(kept, [['tab', 'big', refused]])
  assert.equal(notices.length, 1)
  const [tab, update] = notices[0] as [string, Record<string, any>]
  assert.equal(tab, 'tab')
  assert.deepEqual({ id: update.id, rejected: update.rejected, kept: update.kept },
    { id: 'big', rejected: true, kept: { bytes: refused.text.length } })
  assert.match(update.warning, /\(4\.0 MB\) was not put back .* It is kept: clear or shorten the input, then press Put back\./)
  assert.equal(JSON.stringify(update).length < 1024, true, 'the notice does not carry the text')
  assert.equal(warn.mock.callCount(), 0, 'nothing is swallowed into a console warning')
})
