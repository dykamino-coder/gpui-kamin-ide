// Диск, изоляция и CAS черновиков проверяются без браузерного кэша.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { WorkspaceDrafts } from '../src/draft-state.js'
import type { WorkspaceDraft } from '../../webview/shared/workspace-draft.js'

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeweb-drafts-'))
  t.after(() => {
    assert.equal(path.dirname(root), fs.realpathSync(os.tmpdir()))
    assert.ok(path.basename(root).startsWith('bridgeweb-drafts-'))
    fs.rmSync(root, { recursive: true })
  })
  const store = (workspace = '/workspace', server = 'ws://fixture', token = 'synthetic-draft-secret') => new WorkspaceDrafts(root, workspace, server, token)
  return { root, store, file: path.join(root, 'workspace-drafts.json') }
}
const empty = { text: '', attachments: [] }
const draft = { text: 'несохранённый текст', attachments: [{ path: '/workspace/proof.txt', name: 'proof.txt', ext: 'txt' }] }

test('round3 B1 acknowledged outgoing messages survive restart beside the next draft without rewriting payloads', t => {
  const { store } = fixture(t)
  const host = store()
  const outgoing = [{ id: 'outgoing-1', ...draft }]
  assert.equal(host.update('first', 0, { text: '', attachments: [], outgoing }).accepted, true)
  const writes: string[] = []
  const original = fs.writeFileSync
  t.mock.method(fs, 'writeFileSync', (...args: Parameters<typeof fs.writeFileSync>) => { writes.push(String(args[1])); return original(...args) })
  assert.equal(host.update('first', 1, { text: 'next draft' }).accepted, true)
  assert.equal(writes.length, 1)
  assert.equal(writes[0].includes('proof.txt'), false)
  assert.deepEqual(store().get('first').value, { text: 'next draft', attachments: [], outgoing })
  assert.equal(host.update('first', 2, { text: 'next draft', outgoing: [] }).accepted, true)
  assert.equal(store().get('first').value.outgoing?.length ?? 0, 0)
})
function assertState(actual: ReturnType<WorkspaceDrafts['get']>, expected: { revision: number; value: WorkspaceDraft }) {
  assert.deepEqual({ revision: actual.revision, value: actual.value }, expected)
  assert.match(actual.manifest!, /^[a-f0-9]{64}$/)
}

test('text-only edits persist without writing attachment payloads again', t => {
  const { store } = fixture(t)
  const host = store()
  const payload = 'data:image/png;base64,' + 'a'.repeat(1024 * 1024)
  host.update('first', 0, { text: 'first', attachments: [{ path: '/proof', name: 'proof', ext: '', dataUri: payload }] })
  const writes: string[] = []
  const original = fs.writeFileSync
  t.mock.method(fs, 'writeFileSync', (...args: Parameters<typeof fs.writeFileSync>) => {
    writes.push(String(args[1]))
    return original(...args)
  })
  for (let revision = 1; revision <= 10; revision++) {
    const reply = host.update('first', revision, { text: `edit ${revision}` })
    assert.equal(reply.accepted, true)
    assert.equal(reply.state.value.attachments, undefined)
  }
  assert.equal(writes.length, 10)
  assert.equal(writes.some(data => data.includes(payload)), false)
  assert.equal(store().get('first').value.attachments[0].dataUri, payload)
  assert.equal(store().get('first').value.text, 'edit 10')
})

test('A7 text edits do not probe a persisted manifest again for every chat', t => {
  const { store } = fixture(t)
  const host = store()
  for (let i = 0; i < 40; i++) host.update(`chat-${i}`, 0, empty)
  const exists = fs.existsSync
  const probes: string[] = []
  t.mock.method(fs, 'existsSync', (file: fs.PathLike) => {
    if (String(file).endsWith('.json') && String(file).includes('workspace-draft-manifests')) probes.push(String(file))
    return exists(file)
  })
  host.update('chat-0', 1, { text: 'edit' })
  assert.equal(probes.length, 0)
})

test('B6 every accepted escaped-text index can be reopened within the physical size limit', t => {
  const { store, file } = fixture(t)
  const host = store()
  let rejected = false
  for (let i = 0; i < 100; i++) {
    try { host.update(`quoted-${i}`, 0, { text: '"'.repeat(192 * 1024), attachments: [] }) }
    catch (error) { assert.match(String(error), /32 MiB/); rejected = true; break }
  }
  assert.equal(rejected, true)
  assert.ok(fs.statSync(file).size <= 32 * 1024 * 1024)
  assert.doesNotThrow(() => store())
})

test('acknowledged drafts survive restart, stale clears cannot overwrite, and empty revisions prevent resurrection', t => {
  const { store, file, root } = fixture(t)
  let host = store()
  assertState(host.get('first'), { revision: 0, value: empty })
  assert.equal(host.update('first', 0, draft).accepted, true)
  host = store()
  assertState(host.get('first'), { revision: 1, value: draft })
  assert.equal(host.update('first', 0, empty).accepted, false)
  assert.equal(host.update('first', 1, empty).accepted, true)
  assert.equal(store().update('first', 1, draft).accepted, false)
  assertState(store().get('first'), { revision: 2, value: empty })
  assertState(host.get('second'), { revision: 0, value: empty })
  assert.equal(fs.readFileSync(file, 'utf8').includes('synthetic-draft-secret'), false)
  assert.deepEqual(fs.readdirSync(root), ['workspace-draft-manifests', 'workspace-drafts.json'])
  for (const other of [store('/other'), store(undefined, 'ws://other'), store(undefined, undefined, 'rotated')]) {
    assertState(other.get('first'), { revision: 0, value: empty })
  }
  host.prune(['second'])
  assertState(store().get('first'), { revision: 0, value: empty })
})

test('invalid and oversized drafts reject before changing accepted memory or disk; failed replacement leaves no temp file', t => {
  const { store, file, root } = fixture(t)
  const host = store()
  host.update('first', 0, draft)
  const before = fs.readFileSync(file, 'utf8')
  for (const input of [null, { text: 42, attachments: [] }, { ...empty, extra: true },
    { text: 'x'.repeat(256 * 1024 + 1), attachments: [] }, { ...empty, attachments: Array(33).fill(draft.attachments[0]) },
    { ...empty, attachments: [{ path: '/proof', name: 'proof', ext: '', dataUri: 'http://remote' }] },
    { ...empty, attachments: [{ path: '/proof', name: 'proof', ext: '', dataUri: 'data:image/png;base64,' + 'a'.repeat(8 * 1024 * 1024) }] }]) {
    assert.throws(() => host.update('first', 1, input), /Invalid|exceeds/)
    assert.equal(fs.readFileSync(file, 'utf8'), before)
  }
  for (const revision of [-1, 1.1, '1', NaN]) assert.throws(() => host.update('first', revision, empty), /revision/)
  assert.throws(() => host.update('__proto__', 0, empty), /session/)
  // A directory at the target makes rename fail on Windows and Linux alike.
  fs.unlinkSync(file); fs.mkdirSync(file)
  assert.throws(() => host.update('first', 1, empty))
  assertState(host.get('first'), { revision: 1, value: draft })
  assert.deepEqual(fs.readdirSync(root), ['workspace-draft-manifests', 'workspace-drafts.json'])
})

test('corrupt matching-scope disk never silently becomes an empty writable store', t => {
  const { store, file } = fixture(t)
  store().update('first', 0, draft)
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
  for (const bad of ['{', 'null', JSON.stringify({ ...saved, states: { first: { revision: 0, value: draft } } }),
    JSON.stringify({ ...saved, states: { first: { revision: 1, value: { text: 2 } } } })]) {
    fs.writeFileSync(file, bad)
    assert.throws(() => store())
    assert.equal(fs.readFileSync(file, 'utf8'), bad)
  }
})

test('session and aggregate limits reject without changing accepted drafts', t => {
  const { store, file } = fixture(t)
  const host = store()
  for (let i = 0; i < 128; i++) host.update(`tab-${i}`, 0, empty)
  assert.throws(() => host.update('overflow', 0, empty), /Too many/)
  assertState(store().get('overflow'), { revision: 0, value: empty })
  host.prune(['tab-0'])
  const large = { text: '', attachments: [{ path: '/proof', name: 'proof', ext: '',
    dataUri: 'data:image/png;base64,' + 'a'.repeat(7 * 1024 * 1024) }] }
  for (let i = 1; i <= 4; i++) host.update(`large-${i}`, 0, large)
  const before = fs.readFileSync(file, 'utf8')
  assert.throws(() => host.update('large-5', 0, large), /32 MiB/)
  assertState(host.get('large-5'), { revision: 0, value: empty })
  assert.equal(fs.readFileSync(file, 'utf8'), before)
})
