import assert from 'node:assert/strict'
import { once, EventEmitter } from 'node:events'
import fs from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { WebSocket, WebSocketServer } from 'ws'
import { WorkspaceSessionState } from '../src/session-state.js'
import { retryHeld } from '../../packages/host/move-folder.js'
import { WorkspaceDrafts } from '../../packages/host/draft-state.js'
import { startRuntimeProcess } from './fixtures/runtime-process.js'
import { waitFrame } from './fixtures/runtime-protocol.js'

test('a restored chat keeps the permissions its user chose, on every engine, across two restarts', async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeweb-runtime-permissions-')))
  const home = path.join(root, 'home'), tmp = path.join(root, 'tmp'), storage = path.join(root, 'storage')
  for (const directory of [home, tmp, storage]) fs.mkdirSync(directory)
  const cleanup: Array<() => void | Promise<void>> = []
  t.after(async () => {
    for (const close of cleanup.reverse()) await close()
    assert.equal(path.dirname(root), fs.realpathSync(os.tmpdir()))
    assert.ok(path.basename(root).startsWith('bridgeweb-runtime-permissions-'))
    await retryHeld(() => fs.promises.rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }))
  })
  const http = createServer((request, response) => { request.resume(); response.end('{}') })
  const upstream = new WebSocketServer({ server: http })
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve))
  const upstreamUrl = `ws://127.0.0.1:${(http.address() as { port: number }).port}`
  upstream.on('connection', socket => socket.on('message', raw => {
    const frame = JSON.parse(raw.toString())
    if (['session:create', 'session:resume'].includes(frame.type)) socket.send(JSON.stringify({ type: 'session:created', sessionId: 'fixture-session' }))
  }))
  cleanup.push(async () => {
    for (const socket of upstream.clients) socket.terminate()
    await new Promise<void>(resolve => upstream.close(() => resolve()))
    await new Promise<void>(resolve => http.close(() => resolve()))
  })
  // Manual chosen by the user, saved with its origin.
  const manual = { workspace: 'ask', engine: 'ask', origin: 'manual' }
  const tabs = ['claude', 'codex', 'antigravity'].map((engine, i) => ({
    id: `chosen-${engine}`, engine, cwd: root, label: `#${i + 1}`, createdAt: '2026-12-04T00:00:00Z',
    workspacePermission: 'ask', permissionSelection: manual,
  }))
  // An old Antigravity chat: the automatic 'ask' written without an origin.
  const legacy = { id: 'legacy-antigravity', engine: 'antigravity', cwd: root, label: '#4',
    createdAt: '2026-12-04T00:00:00Z', workspacePermission: 'ask' }
  await new WorkspaceSessionState(storage, root, upstreamUrl, 'synthetic-workspace-token').save([...tabs, legacy], tabs[0].id)
  for (let restart = 0; restart < 2; restart++) {
    const { child, exited, ready } = await startRuntimeProcess(root, tmp, home, upstreamUrl, cleanup)
    const login = await fetch(`${ready.origin}/auth/login`, { method: 'POST', headers: { Origin: ready.origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'synthetic-workspace-token' }) })
    const cookie = login.headers.get('set-cookie')!.split(';')[0]
    const socket = new WebSocket(ready.origin.replace('http:', 'ws:') + '/bridge', { headers: { Origin: ready.origin, Cookie: cookie } })
    cleanup.push(() => socket.terminate())
    const frames: any[] = [], events = new EventEmitter()
    socket.on('message', raw => { frames.push(JSON.parse(raw.toString())); events.emit('frame') })
    await once(socket, 'open')
    socket.send(JSON.stringify({ kind: 'send', channel: 'workspace:sync', args: [] }))
    const snapshot = await waitFrame(frames, events, frame => frame.channel === 'workspace:snapshot-start', 'snapshot')
    for (const tab of snapshot.args[0].filter((tab: any) => tab.id !== legacy.id)) {
      assert.equal(tab.workspacePermission, 'ask', `${tab.engine} after restart ${restart + 1}`)
      assert.deepEqual(tab.permissionSelection, manual, `${tab.engine} after restart ${restart + 1}`)
    }
    // The old chat is reset once; the reset is saved with its origin, so the
    // next restart reads it as a choice, not as the old automatic 'ask'.
    const old = snapshot.args[0].find((tab: any) => tab.id === legacy.id)
    assert.equal(old.workspacePermission, 'bypassPermissions', `legacy after restart ${restart + 1}`)
    assert.equal(old.permissionSelection?.origin, 'default', `legacy after restart ${restart + 1}`)
    if (restart === 1) {
      const saved = JSON.parse(fs.readFileSync(path.join(storage, 'workspace-sessions.json'), 'utf8'))
      assert.equal(saved.tabs.find((tab: any) => tab.id === legacy.id).permissionSelection.origin, 'default')
    }
    socket.terminate()
    child.send('shutdown')
    await exited
  }
})

test('every workspace document receives recovery counts from disk and runtime failures', async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeweb-runtime-recovery-')))
  const home = path.join(root, 'home'), tmp = path.join(root, 'tmp'), storage = path.join(root, 'storage')
  for (const directory of [home, tmp, storage]) fs.mkdirSync(directory)
  const cleanup: Array<() => void | Promise<void>> = []
  t.after(async () => {
    for (const close of cleanup.reverse()) await close()
    assert.equal(path.dirname(root), fs.realpathSync(os.tmpdir()))
    assert.ok(path.basename(root).startsWith('bridgeweb-runtime-recovery-'))
    await retryHeld(() => fs.promises.rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }))
  })
  const http = createServer((request, response) => { request.resume(); response.end('{}') })
  const upstream = new WebSocketServer({ server: http })
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve))
  const upstreamUrl = `ws://127.0.0.1:${(http.address() as { port: number }).port}`
  upstream.on('connection', socket => socket.on('message', raw => {
    const frame = JSON.parse(raw.toString())
    if (['session:create', 'session:resume'].includes(frame.type)) socket.send(JSON.stringify({ type: 'session:created', sessionId: 'fixture-session' }))
  }))
  cleanup.push(async () => {
    for (const socket of upstream.clients) socket.terminate()
    await new Promise<void>(resolve => upstream.close(() => resolve()))
    await new Promise<void>(resolve => http.close(() => resolve()))
  })
  // 'Not an engine' is no engine id at all; a well-formed id the server may not
  // register is restored and left to the server (W36).
  const tabs = ['claude', 'codex', 'antigravity', 'Not an engine', 'claude'].map((engine, i) => ({
    id: `restored-${i}`, engine, cwd: i === 4 ? path.join(root, 'missing') : root,
    label: `#${i + 1}`, createdAt: '2026-12-04T00:00:00Z',
  }))
  const store = new WorkspaceSessionState(storage, root, upstreamUrl, 'synthetic-workspace-token')
  const conversationId = '00000000-0000-4000-8000-000000000011'
  tabs.push(Object.assign({ ...tabs[4], id: 'resume-me', label: '#6' }, { conversationId }))
  tabs.push({ ...tabs[4], id: 'close-me', label: '#7' })
  await store.save(tabs, tabs[0].id)
  const drafts = () => new WorkspaceDrafts(storage, root, upstreamUrl, 'synthetic-workspace-token')
  const original = { text: 'resume after remount', attachments: [] }
  await drafts().update(tabs[4].id, 0, original)
  await drafts().update('resume-me', 0, original)
  const file = path.join(storage, 'workspace-sessions.json')
  const disk = JSON.parse(fs.readFileSync(file, 'utf8'))
  fs.writeFileSync(file, JSON.stringify({ ...disk, tabs: [...tabs, { ...tabs[1], id: 'bad-shape', cwd: 42 }, tabs[0]] }))
  const { child, exited, ready, runtimeOutput } = await startRuntimeProcess(root, tmp, home, upstreamUrl, cleanup)
  const login = await fetch(`${ready.origin}/auth/login`, { method: 'POST', headers: { Origin: ready.origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'synthetic-workspace-token' }) })
  const cookie = login.headers.get('set-cookie')!.split(';')[0]
  for (let document = 0; document < 2; document++) {
    const socket = new WebSocket(ready.origin.replace('http:', 'ws:') + '/bridge', { headers: { Origin: ready.origin, Cookie: cookie } })
    cleanup.push(() => socket.terminate())
    const frames: any[] = [], events = new EventEmitter()
    socket.on('message', raw => { frames.push(JSON.parse(raw.toString())); events.emit('frame') })
    await once(socket, 'open')
    socket.send(JSON.stringify({ kind: 'send', channel: 'workspace:sync', args: [] }))
    const snapshot = await waitFrame(frames, events, frame => frame.channel === 'workspace:snapshot-start', 'snapshot')
    assert.deepEqual(snapshot.args[0].map((tab: any) => tab.id), tabs.slice(0, 3).map(tab => tab.id))
    assert.equal(snapshot.args[2].skipped, 6)
    assert.equal(snapshot.args[2].reasons['invalid session record'], 1)
    assert.equal(snapshot.args[2].reasons['duplicate ID'], 1)
    assert.equal(snapshot.args[2].reasons['Unavailable session engine'], 1)
    assert.match(Object.keys(snapshot.args[2].reasons).join('\n'), /missing/i)
    if (document === 1) {
      let id = 0
      const invoke = (channel: string, ...args: unknown[]) => {
        const n = ++id
        socket.send(JSON.stringify({ kind: 'invoke', id: n, generation: 'recovery', channel, args }))
        return waitFrame(frames, events, f => f.kind === 'invoke-reply' && f.id === n, channel)
      }
      // Directory notifications can precede the replacement or be coalesced.
      // Listen before issuing commands and check the real file after rename.
      child.on('message', message => events.emit(message === 'membership-written' ? 'saved' : 'control', message))
      const message = (label: string) => once(events, 'control', { signal: t.signal }).catch(cause => {
        throw new Error(`Waiting for the runtime child: ${label}`, { cause })
      })
      const control = async (op: string, expected: string) => {
        const reply = message(expected)
        child.send(op)
        assert.equal((await reply)[0], expected)
      }
      const select = (tabId: string) => socket.send(JSON.stringify({ kind: 'send', channel: 'tab:switch', args: [tabId] }))
      await control('hold-membership', 'membership-armed')
      const held = message('membership-held')
      const creating = invoke('tab:create', { cwd: root, tabId: 'held-chat' })
      assert.equal((await held)[0], 'membership-held')
      select(tabs[1].id)
      await waitFrame(frames, events, f => f.channel === 'tab:switched' && f.args[0] === tabs[1].id, 'switch')
      await waitFrame(frames, events, f => f.channel === 'tab:list-changed' && f.args[0].some((t: any) => t.id === 'held-chat'), 'held list')
      assert.equal((await invoke('tab:get-active')).result, tabs[1].id)
      assert.equal((await invoke('tab:list')).result.length, 4)
      assert.equal((await invoke('tab:list-snapshot')).result.tabs.length, 4)
      assert.ok(!frames.some(f => f.kind === 'invoke-reply' && f.id === 1))
      child.send('release-membership')
      const reply = await creating
      assert.equal(reply.ok, true)
      for (const snapshotFile of [file, file + '.bak']) {
        const ids = JSON.parse(fs.readFileSync(snapshotFile, 'utf8')).tabs.map((tab: { id: string }) => tab.id)
        assert.ok(ids.includes(reply.result))
        assert.ok(ids.includes(tabs[4].id), 'skipped chat retained')
      }
      await waitFrame(frames, events, f => f.channel === 'tab:list-changed' && f.args[0].some((tab: { id: string }) => tab.id === reply.result), 'created list')
      assert.deepEqual(drafts().get(tabs[4].id).value, original)
      const onDisk = async (label: string, done: () => boolean) => {
        try {
          const signal = AbortSignal.timeout(10000)
          while (!done()) await once(events, 'saved', { signal })
        } catch (cause) {
          const failures = [...runtimeOutput().matchAll(/Could not persist workspace session state: ([A-Z]+|disk full)/g)]
          throw new Error(`Waiting for workspace membership on disk: ${label}, current=${done()}, errors=${failures.map(m => m[1])}`, { cause })
        }
      }
      const savedIds = () => JSON.parse(fs.readFileSync(file, 'utf8')).tabs.map((tab: { id: string }) => tab.id)
      const resumed = await invoke('session:resume', { cwd: root, conversationId })
      assert.equal(resumed.ok, true)
      assert.ok(!savedIds().includes('resume-me'))
      assert.deepEqual(drafts().get(resumed.result).value, original)
      socket.send(JSON.stringify({ kind: 'send', channel: 'tab:close', args: [resumed.result] }))
      await waitFrame(frames, events, f => f.channel === 'tab:list-changed' && f.args[0].length === 4 && !f.args[0].some((t: any) => t.id === resumed.result), 'close resumed')
      await onDisk('close resumed', () => !savedIds().includes(resumed.result))
      assert.ok(!savedIds().includes('resume-me'))
      assert.ok(!savedIds().includes(tabs[3].id))
      assert.ok(!savedIds().includes('bad-shape'))
      socket.send(JSON.stringify({ kind: 'send', channel: 'tab:close', args: ['close-me'] }))
      await onDisk('close skipped', () => !savedIds().includes('close-me'))

      await control('fail-membership', 'membership-blocked')
      const warned = message('storage-warning')
      const request = { cwd: root, tabId: 'survives-failure' }
      assert.equal((await invoke('tab:create', request)).result, request.tabId)
      assert.equal((await warned)[0], 'storage-warning')
      assert.equal((await invoke('tab:create', request)).result, request.tabId)
      assert.equal((await invoke('tab:get-active')).result, request.tabId)
      assert.equal((await invoke('tab:list-snapshot')).result.tabs.length, 5)
      assert.equal((await invoke('tab:list')).result.filter((t: any) => t.id === request.tabId).length, 1)
      assert.ok(!savedIds().includes(request.tabId))
      await control('allow-membership', 'membership-allowed')
      select(tabs[0].id)
      await onDisk('retry after failure', () => savedIds().includes(request.tabId))
    }
    socket.terminate()
  }
  child.send('shutdown')
  const [code] = await Promise.race([exited, new Promise<never>((_, reject) => {
    const timer = setTimeout(() => reject(new Error('Runtime recovery fixture did not exit')), 10000)
    timer.unref()
    exited.finally(() => clearTimeout(timer))
  })])
  assert.equal(code, 0)
  fs.mkdirSync(tabs[4].cwd)
  const next = await startRuntimeProcess(root, tmp, home, upstreamUrl, cleanup)
  const auth = await fetch(next.ready.origin + '/auth/login', { method: 'POST',
    headers: { Origin: next.ready.origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'synthetic-workspace-token' }) })
  const page = new WebSocket(next.ready.origin.replace('http:', 'ws:') + '/bridge',
    { headers: { Origin: next.ready.origin, Cookie: auth.headers.get('set-cookie')!.split(';')[0] } })
  cleanup.push(() => page.terminate())
  const frames: unknown[] = [], events = new EventEmitter()
  page.on('message', raw => { frames.push(JSON.parse(raw.toString())); events.emit('frame') })
  await once(page, 'open')
  page.send(JSON.stringify({ kind: 'send', channel: 'workspace:sync', args: [] }))
  const restored = await waitFrame(frames, events, f => f.channel === 'workspace:snapshot-start', 'snapshot')
  assert.ok(restored.args[0].some((tab: { id: string }) => tab.id === tabs[4].id))
  page.send(JSON.stringify({ kind: 'invoke', id: 1, generation: 'recovery', channel: 'workspace:draft:get', args: [tabs[4].id] }))
  const answer = await waitFrame(frames, events, f => f.kind === 'invoke-reply' && f.id === 1, 'draft read')
  assert.deepEqual(answer.result.value, original)
  page.terminate()
  next.child.send('shutdown')
  await next.exited
})
