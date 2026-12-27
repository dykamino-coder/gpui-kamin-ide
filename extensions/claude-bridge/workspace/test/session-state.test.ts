import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { WorkspaceSessionState } from '../src/session-state.js'

test('invalid scope envelopes recover the readable backup before allowing writes', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeweb-state-'))
  t.after(() => {
    assert.equal(path.dirname(directory), fs.realpathSync(os.tmpdir()))
    assert.ok(path.basename(directory).startsWith('bridgeweb-state-'))
    fs.rmSync(directory, { recursive: true })
  })
  const store = () => new WorkspaceSessionState(directory, '/workspace', 'ws://bridge', 'fixture-token')
  const tabs = [{ id: 'kept', cwd: '/workspace', label: '#1', engine: 'claude', createdAt: new Date().toISOString() }]
  await store().save(tabs, 'kept')
  const file = path.join(directory, 'workspace-sessions.json')
  const valid = fs.readFileSync(file, 'utf8')
  for (const scope of [undefined, null, '', 42, 'broken']) {
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(valid), scope }))
    const recovered = store()
    const restored = recovered.load()
    assert.deepEqual(restored.tabs, tabs)
    assert.equal(restored.active, 'kept')
    assert.match(recovered.recovery.notices.join(' '), /backup/i)
    assert.equal(fs.readFileSync(file + '.bak', 'utf8'), valid)
  }
})

test('restart disk state is atomic, credential-free, scoped and rejects corrupt input', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeweb-state-'))
  t.after(() => {
    assert.equal(path.dirname(directory), fs.realpathSync(os.tmpdir()))
    assert.ok(path.basename(directory).startsWith('bridgeweb-state-'))
    fs.rmSync(directory, { recursive: true })
  })
  const store = (root = '/workspace', url = 'ws://bridge', token = 'synthetic-token') => new WorkspaceSessionState(directory, root, url, token)
  const tabs = [{ id: 'tab-id', cwd: '/workspace', label: '#8', sessionTitle: 'pwd в файл',
    engine: 'future-engine', model: 'model-id', effort: 'low', createdAt: new Date().toISOString() }]
  await store().save(tabs, 'tab-id')
  assert.deepEqual(store().load(), { active: 'tab-id', tabs })
  const file = path.join(directory, 'workspace-sessions.json')
  const disk = fs.readFileSync(file, 'utf8')
  assert.equal(disk.includes('synthetic-token'), false)
  assert.equal(fs.existsSync(file + '.tmp'), false)
  const empty = { active: null, tabs: [] }
  for (const other of [store('/another'), store(undefined, 'ws://other'), store(undefined, undefined, 'rotated-token')]) {
    assert.deepEqual(other.load(), empty)
  }
  for (const bad of ['{', 'null', JSON.stringify({ ...JSON.parse(disk), active: 'unknown' }),
    JSON.stringify({ ...JSON.parse(disk), tabs: [tabs[0], tabs[0]] })]) {
    fs.writeFileSync(file, bad)
    assert.deepEqual(store().load(), { active: 'tab-id', tabs })
  }
  for (const bad of [
    JSON.stringify({ ...JSON.parse(disk), tabs: [{ ...tabs[0], label: '#' + '9'.repeat(100) }] }),
    JSON.stringify({ ...JSON.parse(disk), tabs: [{ ...tabs[0], cwd: 42 }] })]) {
    fs.writeFileSync(file, bad)
    assert.deepEqual(store().load(), empty)
  }
  await store().save([], null)
  assert.deepEqual(store().load(), empty)
})

test('duplicate events skip both writes, but a missing or edited copy and partial saves are repaired', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeweb-state-'))
  t.after(() => fs.rmSync(dir, { recursive: true }))
  const state = new WorkspaceSessionState(dir, '/workspace', 'ws://fixture', 'synthetic')
  const tabs = [{ id: 'first', label: '#1', createdAt: new Date().toISOString(), cwd: '/workspace', connectionRevision: 1 }]
  const file = path.join(dir, 'workspace-sessions.json')
  const rename = fs.promises.rename
  const writes = t.mock.method(fs.promises, 'rename')
  await state.save(tabs, 'first')
  const original = fs.readFileSync(file, 'utf8')
  for (let i = 0; i < 10; i++) {
    tabs[0].connectionRevision++
    await state.save(tabs, 'first')
  }
  assert.equal(writes.mock.callCount(), 2)
  fs.unlinkSync(file + '.bak')
  await state.save(tabs, 'first')
  assert.equal(fs.readFileSync(file + '.bak', 'utf8'), original)
  fs.writeFileSync(file, original.replace('#1', '#2'))
  await state.save(tabs, 'first')
  assert.equal(fs.readFileSync(file, 'utf8'), original)
  assert.equal(writes.mock.callCount(), 6)
  writes.mock.mockImplementationOnce(async () => { throw new Error('busy') }, 7)
  await assert.rejects(state.save(tabs, null), /busy/)
  writes.mock.mockImplementation(rename)
  await state.save(tabs, 'first')
  assert.equal(fs.readFileSync(file + '.bak', 'utf8'), original)
  await state.save(tabs, null)
  assert.equal(state.load().active, null)
})

test('a sharing violation replacing membership retries the same synced file and permanent denial still fails',
  { skip: process.platform !== 'win32' }, async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeweb-sharing-'))
    t.after(() => fs.rmSync(dir, { recursive: true }))
    const state = new WorkspaceSessionState(dir, '/workspace', 'ws://fixture', 'synthetic')
    const tabs = [{ id: 'chat', label: '#1', createdAt: new Date().toISOString(), cwd: '/workspace' }]
    await state.save(tabs, null)
    const primary = path.join(dir, 'workspace-sessions.json')
    const rename = fs.promises.rename
    const sources: string[] = []
    let denied = 1
    t.mock.method(fs.promises, 'rename', async (...args: Parameters<typeof rename>) => {
      if (args[1] === primary) {
        sources.push(String(args[0]))
        if (denied-- > 0) throw Object.assign(new Error('sharing violation'), { code: 'EPERM' })
      }
      return rename(...args)
    })
    await state.save(tabs, 'chat')
    assert.equal(state.load().active, 'chat')
    assert.equal(sources.length, 2)
    assert.equal(sources[0], sources[1])
    denied = Infinity
    await assert.rejects(state.save(tabs, null), /sharing violation/)
    assert.equal(state.load().active, 'chat')
    assert.ok(!fs.readdirSync(dir).some(name => name.endsWith('.tmp')))
  })
