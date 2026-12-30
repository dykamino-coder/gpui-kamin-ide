// A refusal the host puts into a draft nobody edited since the send may meet a
// page whose newer text has not reached the host yet (live acceptance 1.0.180,
// K3): the draft state every page hears names the messages it put back, so that
// page does not call the change another page's draft.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { WorkspaceDrafts } from '../../draft-state.js'
import { WorkspaceRefusalRestores } from '../../refusal-restores.js'

test('a page is told what came back since the text it may have typed over, and what of it the person took back', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeweb-returned-'))
  t.after(() => fs.rmSync(root, { recursive: true }))
  const drafts = new WorkspaceDrafts(root, '/workspace', 'ws://fixture', 'synthetic-returned-secret')
  const announced: unknown[] = []
  const restores = new WorkspaceRefusalRestores(drafts, (_tab, id) => ({ draft: { text: `message ${id}`, attachments: [] }, unrestored: [] }),
    (_tab, state) => { announced.push(state) }, undefined, { keep() {}, notice() {} })
  restores.sent('tab', 'one')
  await restores.observe({ kind: 'event', channel: 'session:submission',
    args: ['tab', { id: 'one', text: 'message one', state: 'cancelled', rejected: true }] })
  assert.equal(drafts.get('tab').value.text, 'message one')
  assert.deepEqual(announced.at(-1), { revision: 1, manifest: drafts.get('tab').manifest,
    value: { text: 'message one', attachments: [] }, over: 0, returned: [{ revision: 1, value: { text: 'message one', attachments: [] } }] })
  assert.ok(await restores.returnQueue('tab', [{ text: 'queued', attachments: [] }], ['two']))
  const { over, returned } = announced.at(-1) as Record<string, unknown>
  assert.deepEqual({ over, returned }, { over: 0, returned: [{ revision: 1, value: { text: 'message one', attachments: [] } },
    { revision: 2, value: { text: 'queued', attachments: [] }, asked: true }] })
})
