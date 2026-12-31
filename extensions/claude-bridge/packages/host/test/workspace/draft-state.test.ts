import { flushStateWrites } from '../../state-writer.js'
// Диск, изоляция и CAS черновиков проверяются без браузерного кэша.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { WorkspaceDrafts } from '../../draft-state.js'
import { MAX_DRAFT_BYTES, type WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'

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
  /** Every stored chat file and its content. */
  const disk = () => fs.existsSync(directory)
    ? Object.fromEntries(fs.readdirSync(directory).map(name => [name, fs.readFileSync(path.join(directory, name), 'utf8')])) : {}
  return { root, store, directory, chat, disk, legacy: path.join(root, 'workspace-drafts.json') }
}
const empty = { text: '', attachments: [] }
const draft = { text: 'несохранённый текст', attachments: [{ path: '/workspace/proof.txt', name: 'proof.txt', ext: 'txt' }] }

function assertState(actual: ReturnType<WorkspaceDrafts['get']>, expected: { revision: number; value: WorkspaceDraft }) {
  assert.deepEqual({ revision: actual.revision, value: actual.value }, expected)
  assert.match(actual.manifest!, /^[a-f0-9]{64}$/)
}

test('text-only edits persist without writing attachment payloads again', async t => {
  const { store } = fixture(t)
  const host = store()
  const payload = 'data:image/png;base64,' + 'a'.repeat(1024 * 1024)
  await host.update('first', 0, { text: 'first', attachments: [{ path: '/proof', name: 'proof', ext: '', dataUri: payload }] })
  const writes: string[] = []
  const original = fs.promises.rename
  t.mock.method(fs.promises, 'rename', async (...args: Parameters<typeof original>) => {
    writes.push(await fs.promises.readFile(args[0], 'utf8'))
    return original(...args)
  })
  for (let revision = 1; revision <= 10; revision++) {
    const reply = await host.update('first', revision, { text: `edit ${revision}` })
    assert.equal(reply.accepted, true)
    assert.equal(reply.state.value.attachments, undefined)
  }
  assert.equal(writes.length, 10)
  assert.equal(writes.some(data => data.includes(payload)), false)
  assert.equal(store().get('first').value.attachments[0].dataUri, payload)
  assert.equal(store().get('first').value.text, 'edit 10')
})

test('A7 text edits do not probe a persisted manifest again for every chat', async t => {
  const { store } = fixture(t)
  const host = store()
  for (let i = 0; i < 40; i++) await host.update(`chat-${i}`, 0, empty)
  const exists = fs.existsSync
  const probes: string[] = []
  t.mock.method(fs, 'existsSync', (file: fs.PathLike) => {
    if (String(file).endsWith('.json') && String(file).includes('workspace-draft-manifests')) probes.push(String(file))
    return exists(file)
  })
  await host.update('chat-0', 1, { text: 'edit' })
  assert.equal(probes.length, 0)
})

test('B6 every accepted escaped-text index can be reopened within the physical size limit', async t => {
  const { store, disk } = fixture(t)
  const host = store()
  let rejected = false
  for (let i = 0; i < 100; i++) {
    try { await host.update(`quoted-${i}`, 0, { text: '"'.repeat(192 * 1024), attachments: [] }) }
    catch (error) { assert.match(String(error), /32 MiB/); rejected = true; break }
  }
  assert.equal(rejected, true)
  assert.ok(Object.values(disk()).reduce((sum, data) => sum + Buffer.byteLength(data), 0) <= 32 * 1024 * 1024)
  assert.doesNotThrow(() => store())
})

test('acknowledged drafts survive restart, stale clears cannot overwrite, and empty revisions prevent resurrection', async t => {
  const { store, disk, root } = fixture(t)
  let host = store()
  assertState(host.get('first'), { revision: 0, value: empty })
  assert.equal((await host.update('first', 0, draft)).accepted, true)
  host = store()
  assertState(host.get('first'), { revision: 1, value: draft })
  assert.equal((await host.update('first', 0, empty)).accepted, false)
  assert.equal((await host.update('first', 1, empty)).accepted, true)
  assert.equal((await store().update('first', 1, draft)).accepted, false)
  assertState(store().get('first'), { revision: 2, value: empty })
  assertState(host.get('second'), { revision: 0, value: empty })
  assert.equal(Object.values(disk()).some(data => data.includes('synthetic-draft-secret')), false)
  assert.deepEqual(fs.readdirSync(root), ['workspace-draft-manifests', 'workspace-drafts'])
  for (const other of [store('/other'), store(undefined, 'ws://other'), store(undefined, undefined, 'rotated')]) {
    assertState(other.get('first'), { revision: 0, value: empty })
  }
  await host.prune(['second'])
  assertState(store().get('first'), { revision: 0, value: empty })
})

test('a draft holds the largest message the server takes, and keeps it across a restart', async t => {
  const { store } = fixture(t)
  // A refused message goes back to its draft: the store must hold whatever the
  // server could have taken (its input budget, 4 MiB; the server's own test
  // checks the budget fits a draft), so nothing refused is dropped.
  const text = 'я'.repeat(2 * 1024 * 1024)
  assert.equal((await store().update('big', 0, { text, attachments: [] })).accepted, true)
  assert.equal(store().get('big').value.text, text)
})

test('invalid and oversized drafts reject before changing accepted memory or disk; failed replacement leaves no temp file', async t => {
  const { store, chat, directory } = fixture(t)
  const file = chat('first')
  const host = store()
  await host.update('first', 0, draft)
  const before = fs.readFileSync(file, 'utf8')
  await assert.rejects(host.update('first', 1, { text: 'x'.repeat(MAX_DRAFT_BYTES + 1) }), /8 MiB.*Shorten/)
  await assert.rejects(host.update('first', 1, { ...empty, attachments: Array(33).fill(draft.attachments[0]) }), /32 files.*separately/)
  for (const input of [null, { text: 42, attachments: [] }, { ...empty, extra: true }, { ...empty, attachments: [{ path: '/proof', name: 'proof', ext: '', dataUri: 'http://remote' }] },
    { ...empty, attachments: [{ path: '/proof', name: 'proof', ext: '', dataUri: 'data:image/png;base64,' + 'a'.repeat(8 * 1024 * 1024) }] }]) {
    await assert.rejects(() => host.update('first', 1, input), /Invalid|exceeds/)
    assert.equal(fs.readFileSync(file, 'utf8'), before)
  }
  for (const revision of [-1, 1.1, '1', NaN]) await assert.rejects(() => host.update('first', revision, empty), /revision/)
  await assert.rejects(() => host.update('__proto__', 0, empty), /session/)
  // A directory at the target makes rename fail on Windows and Linux alike.
  fs.unlinkSync(file); fs.mkdirSync(file)
  await assert.rejects(() => host.update('first', 1, empty))
  assertState(host.get('first'), { revision: 1, value: draft })
  assert.deepEqual(fs.readdirSync(directory), [path.basename(file)], 'no temporary file is left')
})

test('a damaged draft is kept aside and reported, and the other chats keep theirs', async t => {
  const { store, chat } = fixture(t)
  const warn = t.mock.method(console, 'warn', () => {})
  const file = chat('first')
  await store().update('first', 0, draft)
  await store().update('other', 0, draft)
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
  for (const bad of ['{', 'null', JSON.stringify({ ...saved, revision: 0 }), JSON.stringify({ ...saved, text: 2 }),
    JSON.stringify({ ...saved, id: 'second' })]) {
    fs.writeFileSync(file, bad)
    const reported = warn.mock.callCount()
    const host = store()
    assert.equal(warn.mock.callCount(), reported + 1)
    await flushStateWrites()
    assert.equal(fs.readFileSync(file + '.damaged', 'utf8'), bad)
    assertState(host.get('first'), { revision: 0, value: empty })
    assertState(host.get('other'), { revision: 1, value: draft })
    assert.equal((await host.update('first', 0, draft)).accepted, true)
  }
})

test('a draft whose attachments are lost or damaged keeps its text and can hold them again', async t => {
  const { store, root } = fixture(t)
  t.mock.method(console, 'warn', () => {})
  await store().update('first', 0, draft)
  const [scope] = fs.readdirSync(path.join(root, 'workspace-draft-manifests'))
  const manifest = path.join(root, 'workspace-draft-manifests', scope, store().get('first').manifest + '.json')
  for (const damage of [() => fs.writeFileSync(manifest, '{'), () => fs.rmSync(manifest)]) {
    damage()
    const host = store()
    const { revision, value } = host.get('first')
    assert.deepEqual(value, { text: draft.text, attachments: [] })
    assert.equal((await host.update('first', revision, draft)).accepted, true)
    assert.deepEqual(store().get('first').value, draft)
  }
})

test('attachments no draft names are removed after a day, and never while a damaged draft may name them', async t => {
  const { store, root, chat } = fixture(t)
  t.mock.method(console, 'warn', () => {})
  const host = store()
  await host.update('kept', 0, draft)
  await host.update('sent', 0, { text: '', attachments: [{ path: '/old', name: 'old', ext: '' }] })
  const old = host.get('sent').manifest + '.json'
  await host.update('sent', 1, empty)
  const [scope] = fs.readdirSync(path.join(root, 'workspace-draft-manifests'))
  const directory = path.join(root, 'workspace-draft-manifests', scope)
  store()
  assert.ok(fs.existsSync(path.join(directory, old)), 'another window may be about to name it')
  const before = new Date(Date.now() - 25 * 60 * 60_000)
  for (const name of fs.readdirSync(directory)) fs.utimesSync(path.join(directory, name), before, before)
  fs.writeFileSync(chat('broken'), '{')
  store()
  assert.ok(fs.existsSync(path.join(directory, old)))
  await flushStateWrites()
  fs.rmSync(chat('broken') + '.damaged')
  assert.deepEqual(store().get('kept').value, draft)
  await flushStateWrites()
  assert.equal(fs.existsSync(path.join(directory, old)), false)
  assert.deepEqual(store().get('kept').value, draft)
})

test('session and aggregate limits reject without changing accepted drafts', async t => {
  const { store, disk } = fixture(t)
  const host = store()
  for (let i = 0; i < 128; i++) await host.update(`tab-${i}`, 0, draft)
  await assert.rejects(() => host.update('overflow', 0, draft), /Too many/)
  assertState(store().get('overflow'), { revision: 0, value: empty })
  await host.prune(['tab-0'])
  const large = { text: '', attachments: [{ path: '/proof', name: 'proof', ext: '',
    dataUri: 'data:image/png;base64,' + 'a'.repeat(7 * 1024 * 1024) }] }
  for (let i = 1; i <= 4; i++) await host.update(`large-${i}`, 0, large)
  const before = disk()
  await assert.rejects(() => host.update('large-5', 0, large), /32 MiB/)
  assertState(host.get('large-5'), { revision: 0, value: empty })
  assert.deepEqual(disk(), before)
})

test('an edit in one chat writes only that chat, however many other drafts exist', async t => {
  const { store } = fixture(t)
  const host = store()
  const other = 'other chat text '.repeat(4096)
  for (let i = 0; i < 20; i++) await host.update(`chat-${i}`, 0, { text: other, attachments: [] })
  const writes: string[] = []
  const original = fs.promises.rename
  t.mock.method(fs.promises, 'rename', async (...args: Parameters<typeof original>) => {
    writes.push(await fs.promises.readFile(args[0], 'utf8'))
    return original(...args)
  })
  assert.equal((await host.update('chat-0', 1, { text: 'short' })).accepted, true)
  assert.equal(writes.length, 1)
  assert.equal(writes[0].includes('other chat text'), false)
  assert.ok(writes[0].length < 1024)
  assert.equal(store().get('chat-0').value.text, 'short')
  assert.equal(store().get('chat-1').value.text, other)
})
test('reading a draft returns independent containers without exposing saved attachments', async t => {
  const host = fixture(t).store()
  await host.update('one', 0, draft)
  const copy = host.get('one').value
  copy.text = 'changed'
  copy.attachments[0].name = 'changed'
  copy.attachments.pop()
  assert.deepEqual(host.get('one').value, draft)
})

test('writing under a different profile leaves the legacy file for its owner', async t => {
  const { store, legacy } = fixture(t)
  const scope = createHash('sha256').update(JSON.stringify(['/workspace', 'ws://fixture', 'synthetic-draft-secret'])).digest('hex')
  const original = JSON.stringify({ version: 1, scope, states: { kept: { revision: 1, value: draft } } })
  fs.writeFileSync(legacy, original)
  await store('/different').update('other', 0, empty)
  assert.equal(fs.readFileSync(legacy, 'utf8'), original)
  const owner = store()
  assert.deepEqual(owner.get('kept').value, draft)
  await owner.update('next', 0, empty)
  assert.equal(fs.existsSync(legacy), false)
  assert.deepEqual(store().get('kept').value, draft)
})

test('a draft store of the earlier single-file format moves into chat files on the first write', async t => {
  const { store, root, legacy, disk } = fixture(t)
  const scope = createHash('sha256').update(JSON.stringify(['/workspace', 'ws://fixture', 'synthetic-draft-secret'])).digest('hex')
  const manifest = createHash('sha256').update('[]').digest('hex')
  fs.mkdirSync(path.join(root, 'workspace-draft-manifests', scope), { recursive: true })
  fs.writeFileSync(path.join(root, 'workspace-draft-manifests', scope, manifest + '.json'), '[]')
  fs.writeFileSync(legacy, JSON.stringify({ version: 2, scope, states: { first: { revision: 3, text: 'kept', manifest } } }))
  const host = store()
  assertState(host.get('first'), { revision: 3, value: { text: 'kept', attachments: [] } })
  assert.equal((await host.update('second', 0, { text: 'new', attachments: [] })).accepted, true)
  assert.equal(fs.existsSync(legacy), false)
  assert.equal(Object.keys(disk()).length, 2)
  assertState(store().get('first'), { revision: 3, value: { text: 'kept', attachments: [] } })
  assertState(store().get('second'), { revision: 1, value: { text: 'new', attachments: [] } })
})

test('a draft moves to the lasting name of its chat, on disk too', async t => {
  const { store, chat } = fixture(t)
  const host = store()
  await host.update('tab-1', 0, draft)
  await host.update('tab-1', 1, draft)
  // Nothing under the lasting name: the revision is kept for the client holding it.
  assert.equal(await host.move('tab-1', 'session-a'), undefined)
  assertState(store().get('session-a'), { revision: 2, value: draft })
  assertState(store().get('tab-1'), { revision: 0, value: empty })
  assert.equal(fs.existsSync(chat('tab-1')), false)
  // Both exist: both stay, under a revision newer than theirs, and clients hear it.
  await host.update('tab-2', 0, { text: 'typed', attachments: [] })
  assert.deepEqual((await host.move('tab-2', 'session-a'))?.revision, 3)
  const both = { text: draft.text + '\ntyped', attachments: draft.attachments }
  assertState(store().get('session-a'), { revision: 3, value: both })
  // An empty tab draft never replaces the chat's own.
  await host.update('tab-3', 0, empty)
  await host.move('tab-3', 'session-a')
  assertState(store().get('session-a'), { revision: 4, value: both })
  // The same text under both names is one text.
  await host.update('tab-4', 0, both)
  await host.move('tab-4', 'session-a')
  assertState(store().get('session-a'), { revision: 5, value: both })
})
