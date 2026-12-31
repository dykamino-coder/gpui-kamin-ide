// In the browser the host owns every tab's draft, so the host puts a refused
// message back into it: no page needs to be open, a page reloaded while the
// message was in flight sees it like any other draft change, and it lands once.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { WorkspaceDrafts } from '../../draft-state.js'
import { WorkspaceRefusalRestores } from '../../refusal-restores.js'
import { draftOf, type WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'

function fixture(t: TestContext, held: Record<string, WorkspaceDraft> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeweb-restores-'))
  t.after(() => fs.rmSync(root, { recursive: true }))
  const drafts = new WorkspaceDrafts(root, '/workspace', 'ws://fixture', 'synthetic-restore-secret')
  const broadcasts: unknown[][] = []
  const claimed: string[] = []
  const restores = new WorkspaceRefusalRestores(drafts, (_tab, id) => {
    claimed.push(id)
    const draft = held[id]
    delete held[id]
    return draft && draftOf(draft)
  }, (...args) => { broadcasts.push(['workspace:draft:state', ...args]) },
  (...args) => { broadcasts.push(['workspace:draft:notice', ...args]) })
  const refusal = (id: string, extra: object = {}) => ({ kind: 'event', channel: 'session:submission',
    args: ['tab', { id, text: 'wire text', state: 'cancelled', rejected: true, ...extra }] })
  return { drafts, restores, broadcasts, claimed, refusal }
}
test('a reused tab ID starts a fresh return block and can reuse submission IDs', async t => {
  const f = fixture(t)
  await f.restores.observe(f.refusal('one', { text: 'prior' }))
  await f.restores.observe({ kind: 'event', channel: 'tab:closed', args: ['tab'] })
  await f.drafts.update('tab', f.drafts.get('tab').revision, { text: '', attachments: [] })
  await f.restores.observe(f.refusal('one', { text: 'fresh' }))
  await f.restores.observe(f.refusal('one', { text: 'duplicate' }))
  assert.equal(f.drafts.get('tab').value.text, 'fresh')
  assert.deepEqual(f.claimed, ['one', 'one'])
})

// F9: a refused message put back into a tab that is not in view only left the
// chat; nothing said where it went. Its reason now stays in that tab's input.
test('a refusal put back into the draft tells the tab why', async t => {
  const f = fixture(t)
  const warning = 'Message not sent: the chat closed while reconnecting. Your text was returned to the composer.'
  await f.restores.observe(f.refusal('one', { text: 'queued text', warning }))
  assert.equal(f.drafts.get('tab').value.text, 'queued text')
  assert.deepEqual(f.broadcasts.filter(args => args[0] === 'workspace:draft:notice'), [['workspace:draft:notice', 'tab', warning]])
  // A duplicate receipt returns nothing and says nothing again.
  await f.restores.observe(f.refusal('one', { text: 'queued text', warning }))
  assert.equal(f.broadcasts.filter(args => args[0] === 'workspace:draft:notice').length, 1)
})
const file = (name: string) => ({ path: `/workspace/${name}`, name, ext: 'png' })

test('returning text or a duplicate file does not broadcast the current preview again', async t => {
  const f = fixture(t)
  const image = { ...file('mine.png'), dataUri: 'data:image/png;base64,' + 'A'.repeat(1024 * 1024) }
  const first = await f.drafts.update('tab', 0, { text: 'later', attachments: [image] })
  await f.restores.observe(f.refusal('one', { text: 'first' }))
  assert.ok(await f.restores.returnQueue('tab', [{ text: 'second', attachments: [file('mine.png')] }], ['two']))
  const returned = [{ revision: 2, value: { text: 'first', attachments: [] }, asked: true },
    { revision: 3, value: { text: 'second', attachments: [file('mine.png')] }, asked: true }]
  assert.deepEqual(f.broadcasts, ['first\nlater', 'first\nsecond\nlater'].map((text, i) =>
    ['workspace:draft:state', 'tab', { revision: i + 2, manifest: first.state.manifest, value: { text }, over: 1, returned: returned.slice(0, i + 1) }]))
  assert.deepEqual(f.drafts.get('tab').value.attachments, [image])
})

// This fixture's host has nowhere to keep a refusal (no kept store), so one
// that meets newer typing joins it rather than being dropped. With a store it
// is kept whole instead: refusal-newer-input.test.ts.
test('a refusal goes back into the stored draft with its attachments, once, before newer typing', async t => {
  const f = fixture(t, { one: { text: 'first', attachments: [file('a.png')] }, two: { text: 'second', attachments: [file('b.png')] } })
  await f.drafts.update('tab', 0, { text: 'typed meanwhile', attachments: [file('mine.png')] })
  await f.restores.observe(f.refusal('one'))
  await f.restores.observe(f.refusal('one'))
  await f.restores.observe(f.refusal('two'))
  assert.deepEqual(f.drafts.get('tab').value, {
    text: 'first\nsecond\ntyped meanwhile',
    attachments: [file('a.png'), file('b.png'), file('mine.png')],
  })
  assert.deepEqual(f.claimed, ['one', 'two'])
  // Every page sees the new draft state, the reloaded one included.
  assert.deepEqual(f.broadcasts.map(args => [args[0], args[1], (args[2] as { revision: number }).revision]),
    [['workspace:draft:state', 'tab', 2], ['workspace:draft:state', 'tab', 3]])
})

test('a draft the host did not keep comes from the refusal itself, else its text', async t => {
  const f = fixture(t)
  await f.restores.observe(f.refusal('carried', { restore: { text: 'carried', attachments: [file('c.png')] } }))
  await f.restores.observe(f.refusal('bare', { text: 'bare text\n<bridge-context>history</bridge-context>' }))
  assert.deepEqual(f.drafts.get('tab').value, { text: 'carried\nbare text', attachments: [file('c.png')] })
})

test('an attachment that fails the draft contract is named in the draft notice; the text and the rest come back', async t => {
  const f = fixture(t)
  await f.restores.observe(f.refusal('soft', { restore: { text: 'keep every word',
    attachments: [file('ok.png'), { path: '/workspace/no-name.pdf' }, { path: '/workspace/x.txt', name: 'x.txt', ext: 'txt', dataUri: 'data:text/plain,x' }] } }))
  assert.deepEqual(f.drafts.get('tab').value, { text: 'keep every word', attachments: [file('ok.png')] })
  assert.deepEqual(f.broadcasts.filter(args => args[0] === 'workspace:draft:notice'), [['workspace:draft:notice', 'tab',
    'Not returned to the draft: no-name.pdf, x.txt (incomplete file reference; attach it again).']])
})

test('history and outcomes that are not refusals change nothing', async t => {
  const f = fixture(t, { old: { text: 'old', attachments: [] } })
  await f.restores.observe(f.refusal('old', { snapshot: true }))
  await f.restores.observe(f.refusal('old', { actionRejected: true }))
  await f.restores.observe({ kind: 'event', channel: 'session:submission', args: ['tab', { id: 'old', state: 'read' }] })
  assert.deepEqual(f.drafts.get('tab').value, { text: '', attachments: [] })
  assert.deepEqual(f.claimed, [])
})
