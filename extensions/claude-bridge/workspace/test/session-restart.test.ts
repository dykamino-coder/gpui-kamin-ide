import { endProcessTreeSync } from '../../server/src/shared/process-tree.js'
import assert from 'node:assert/strict'
import { once, EventEmitter } from 'node:events'
import fs from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { WebSocket, WebSocketServer } from 'ws'
import { startRuntimeProcess } from './fixtures/runtime-process.js'
import { waitFrame as waitProtocolFrame } from './fixtures/runtime-protocol.js'

async function waitFrame(...args: Parameters<typeof waitProtocolFrame>) {
  const location = new Error('Restart fixture frame did not arrive')
  try { return await waitProtocolFrame(...args) } catch { throw location }
}

test('real host restores open conversations, titles and active selection from disk after restart', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeweb-restart-'))
  const home = path.join(root, 'home'), tmp = path.join(root, 'tmp')
  fs.mkdirSync(home); fs.mkdirSync(tmp)
  const cleanup: Array<() => void | Promise<void>> = []
  t.after(async () => {
    for (const close of cleanup.reverse()) await close()
    assert.equal(path.dirname(root), fs.realpathSync(os.tmpdir()))
    assert.ok(path.basename(root).startsWith('bridgeweb-restart-'))
    fs.rmSync(root, { recursive: true })
  })
  const http = createServer((req, res) => { req.resume(); res.end('{"ok":true}') })
  const upstream = new WebSocketServer({ server: http })
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve))
  const upstreamUrl = `ws://127.0.0.1:${(http.address() as { port: number }).port}`
  const sockets = new Map<string, WebSocket>()
  const upstreamFrames: any[] = [], upstreamEvents = new EventEmitter()
  upstream.on('connection', socket => socket.on('message', raw => {
    const frame = JSON.parse(raw.toString())
    upstreamFrames.push(frame); upstreamEvents.emit('frame')
    if (frame.type !== 'session:resume') return
    sockets.set(frame.conversationId, socket)
    socket.send(JSON.stringify({ type: 'session:created', sessionId: frame.conversationId, engine: frame.engine, model: frame.model }))
    socket.send(JSON.stringify({ type: 'session:conversation-id', conversationId: frame.conversationId }))
  }))
  cleanup.push(async () => {
    for (const socket of upstream.clients) socket.terminate()
    await new Promise<void>(resolve => upstream.close(() => resolve()))
    await new Promise<void>(resolve => http.close(() => resolve()))
  })
  async function boot() {
    const runtime = await startRuntimeProcess(root, tmp, home, upstreamUrl, cleanup)
    const login = await fetch(runtime.ready.origin + '/auth/login', { method: 'POST',
      headers: { Origin: runtime.ready.origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'synthetic-workspace-token' }) })
    await login.arrayBuffer()
    const socket = new WebSocket(runtime.ready.origin.replace('http:', 'ws:') + '/bridge',
      { headers: { Origin: runtime.ready.origin, Cookie: login.headers.get('set-cookie')!.split(';')[0] } })
    const frames: any[] = [], events = new EventEmitter()
    socket.on('message', raw => { frames.push(JSON.parse(raw.toString())); events.emit('frame') })
    await once(socket, 'open')
    async function closeSocket() {
      if (socket.readyState === WebSocket.CLOSED) return
      const closed = once(socket, 'close')
      socket.terminate()
      await closed
    }
    cleanup.push(closeSocket)
    let id = 0
    return { frames, events, send(channel: string, ...args: unknown[]) { socket.send(JSON.stringify({ kind: 'send', channel, args })) },
      async invoke(channel: string, ...args: unknown[]) {
        const requestId = ++id
        socket.send(JSON.stringify({ kind: 'invoke', id: requestId, generation: 'restart', channel, args }))
        const reply = await waitFrame(frames, events, f => f.kind === 'invoke-reply' && f.id === requestId)
        assert.equal(reply.ok, true, channel)
        return reply.result
      }, async stop(crash = false) {
        await closeSocket()
        if (!crash) runtime.child.send('shutdown')
        else if (process.platform === 'win32') endProcessTreeSync(runtime.child.pid)
        else runtime.child.kill('SIGKILL')
        await runtime.closed
      } }
  }
  async function todo(sessionId: string, requestId: string, todos?: unknown[]) {
    const peer = sockets.get(sessionId)!
    peer.send(JSON.stringify({ type: 'mcp:call', requestId, toolName: todos ? 'TodoWrite' : 'TodoList', input: { todos } }))
    const answer = await waitFrame(upstreamFrames, upstreamEvents, f => f.requestId === requestId &&
      (f.type === 'mcp:response' || f.type === 'mcp:denied'))
    peer.send(JSON.stringify({ type: 'mcp:result-ack', requestId, sessionId, accepted: true }))
    assert.equal(answer.type, 'mcp:response')
    assert.ok(!answer.result.isError)
    return answer.result.content[0].text
  }
  let view = await boot()
  const first = '00000000-0000-4000-8000-000000000001'
  const second = '00000000-0000-4000-8000-000000000002'
  const firstTab = await view.invoke('session:resume', { cwd: root, conversationId: first, engine: 'antigravity', model: 'fake-google-model', effort: 'high' })
  await waitFrame(view.frames, view.events, f => f.channel === 'connection-state-changed' && f.args[0] === firstTab && f.args[1].status === 'connected' && f.args[1].sessionId === first)
  sockets.get(first)!.send(JSON.stringify({ type: 'session:title', title: 'Named persistent conversation' }))
  await waitFrame(view.frames, view.events, f => f.channel === 'tab:list-changed' && f.args[0].some((t: any) => t.sessionTitle === 'Named persistent conversation'))
  const emptyTab = await view.invoke('tab:create', { cwd: root, engine: 'antigravity', effort: 'low' }) // No session:created from this fixture.
  const refused = 'one\ntwo\nthree\nfour'
  view.send('pty-submit-text', emptyTab, refused, 'offline-identity')
  await waitFrame(view.frames, view.events, f => f.channel === 'session:submission' &&
    f.args[0] === emptyTab && f.args[1].id === 'offline-identity' && f.args[1].rejected)
  view.send('pty-submit-text', emptyTab, refused, 'offline-identity')
  const restoredDraft = await view.invoke('workspace:draft:get', emptyTab)
  // The host puts the refused text back into the tab's stored draft, once:
  // the repeated frame of the same refusal changes nothing.
  assert.equal(restoredDraft.revision, 1)
  assert.deepEqual(restoredDraft.value, { text: refused, attachments: [] })
  assert.match(restoredDraft.manifest, /^[a-f0-9]{64}$/)
  assert.equal(upstreamFrames.filter(f => f.type === 'session:submitText' && f.submissionId === 'offline-identity').length, 0)
  const secondTab = await view.invoke('session:resume', { cwd: root, conversationId: second })
  await waitFrame(view.frames, view.events, f => f.channel === 'connection-state-changed' && f.args[0] === secondTab && f.args[1].status === 'connected' && f.args[1].sessionId === second)
  view.send('tab:switch', firstTab)
  const before = await view.invoke('tab:list')
  assert.equal(await view.invoke('tab:get-active'), firstTab)
  const draft = { text: 'Unsent restart proof', attachments: [{ path: path.join(root, 'proof.txt'), name: 'proof.txt', ext: 'txt' }] }
  assert.equal((await view.invoke('workspace:draft:update', firstTab, 0, draft)).accepted, true)
  const savedDraft = await view.invoke('workspace:draft:get', firstTab)
  assert.equal(savedDraft.revision, 1)
  assert.deepEqual(savedDraft.value, draft)
  assert.match(savedDraft.manifest, /^[a-f0-9]{64}$/)
  const emptyDraft = await view.invoke('workspace:draft:get', secondTab)
  assert.equal(emptyDraft.revision, 0)
  assert.deepEqual(emptyDraft.value, { text: '', attachments: [] })
  assert.equal(emptyDraft.manifest, restoredDraft.manifest)
  await view.invoke('tabs:save-state', before.map((tab: any, i: number) => ({ id: tab.id, conversationId: tab.conversationId,
    title: tab.sessionTitle || tab.label, cwd: tab.cwd, pinned: i === 0, order: i, topOrder: 1 - i })))
  const disk = fs.readFileSync(path.join(root, 'storage', 'workspace-sessions.json'), 'utf8')
  assert.equal(disk.includes('synthetic-workspace-token'), false)
  view.send('pty-submit-text', firstTab, 'restart delivery sentinel', 'restart-identity')
  await waitFrame(upstreamFrames, upstreamEvents, f => f.type === 'session:submitText' && f.submissionId === 'restart-identity')
  const todos = [{ content: 'Recover the list', status: 'in_progress' }]
  await todo(first, 'write', todos)
  assert.deepEqual(JSON.parse(await todo(first, 'before-crash')), todos)
  await view.stop(true) // Persistence cannot depend on a graceful-shutdown hook.
  view = await boot()
  const restored = await view.invoke('tab:list')
  assert.equal(restored.length, 3, 'Host restart must recreate the open set before any browser asks')
  assert.deepEqual(restored.map((tab: any) => tab.id), before.map((tab: any) => tab.id), 'Pins/order must still match empty tabs')
  assert.deepEqual(restored.map((t: any) => [t.conversationId, t.sessionTitle, t.label, t.createdAt]),
    before.map((t: any) => [t.conversationId, t.sessionTitle, t.label, t.createdAt]))
  assert.equal(restored.find((tab: any) => tab.id === firstTab).engine, 'antigravity')
  assert.equal(upstreamFrames.filter(f => f.type === 'session:resume' && f.conversationId === first).at(-1).engine, 'antigravity')
  assert.equal(restored.find((tab: any) => tab.id === firstTab).model, 'fake-google-model')
  assert.equal(restored.find((tab: any) => tab.id === firstTab).effort, 'high')
  assert.equal(upstreamFrames.filter(f => f.type === 'session:resume' && f.conversationId === first).at(-1).effort, 'high')
  assert.equal(restored.find((tab: any) => tab.id === emptyTab).effort, 'low')
  const createCount = upstreamFrames.filter(f => f.type === 'session:create').length
  view.send('tab:switch', emptyTab)
  await waitFrame(upstreamFrames, upstreamEvents, f => f.type === 'session:create' &&
    upstreamFrames.filter(frame => frame.type === 'session:create').length > createCount)
  assert.equal(upstreamFrames.filter(f => f.type === 'session:create').at(-1).effort, 'low',
    'A restored tab without a conversation must deliver its saved effort to the CLI launch')
  view.send('tab:switch', firstTab)
  const active = restored.find((tab: any) => tab.conversationId === first)
  view.send('workspace:sync')
  await waitFrame(view.frames, view.events, f => f.channel === 'workspace:snapshot-end')
  const receipt = view.frames.find(f => f.channel === 'session:submission' && f.args[1]?.id === 'restart-identity')?.args[1]
  assert.equal(receipt?.state, 'uncertain', 'Crash recovery must retain an honest delivery receipt')
  assert.equal(receipt.cancelable, false)
  // A view gets the message's preview, never its full text (the host keeps that).
  assert.equal(receipt.text, undefined)
  assert.equal(receipt.preview, 'restart delivery sentinel')
  await waitFrame(view.frames, view.events, f => f.channel === 'connection-state-changed' && f.args[0] === firstTab && f.args[1].status === 'connected')
  view.send('pty-submit-text', firstTab, 'restart delivery sentinel', 'restart-identity')
  view.send('pty-submit-text', firstTab, 'new delivery sentinel', 'new-identity')
  await waitFrame(upstreamFrames, upstreamEvents, f => f.type === 'session:submitText' && f.submissionId === 'new-identity').catch(error => {
    t.diagnostic(JSON.stringify({ stage: 'submission after restart', received: upstreamFrames.map(f => [f.type, f.submissionId]),
      errors: view.frames.filter(f => f.channel === 'workspace:error') }))
    throw error
  })
  assert.equal(upstreamFrames.filter(f => f.type === 'session:submitText' && f.submissionId === 'restart-identity').length, 1,
    'A crash and fresh browser must not allow the same identity to execute twice')
  assert.equal(await view.invoke('tab:get-active'), active.id)
  assert.deepEqual(await view.invoke('workspace:draft:get', firstTab), savedDraft)
  assert.deepEqual(await view.invoke('workspace:draft:get', secondTab), emptyDraft)
  assert.deepEqual(await view.invoke('workspace:draft:update', firstTab, 0, { text: 'stale page', attachments: [] }),
    { accepted: false, state: savedDraft })
  assert.equal((await view.invoke('tabs:restore-state')).find((tab: any) => tab.conversationId === first).pinned, true)
  // The upstream transcript, not a second local database, restores the tool.
  sockets.get(first)!.send(JSON.stringify({ type: 'jsonl:entries', replay: true, entries: [
    { type: 'assistant', uuid: 'write-row', message: { content: [
      { type: 'tool_use', id: 'saved-write', name: 'mcp__bridge__TodoWrite', input: { todos } },
    ] } },
    { type: 'user', uuid: 'result-row', message: { content: [
      { type: 'tool_result', tool_use_id: 'saved-write', content: 'ok' },
    ] } },
  ] }))
  assert.deepEqual(JSON.parse(await todo(first, 'after-crash')), todos)
  view.send('tab:close', active.id)
  await waitFrame(view.frames, view.events, f => f.channel === 'connection-state-changed' && f.args[0] === secondTab && f.args[1].status === 'connected' && f.args[1].sessionId === second)
  assert.equal(await view.invoke('tab:get-active'), secondTab, 'Closing the active restored tab must connect its lazy replacement')
  assert.equal(await todo(second, 'other-tab'), 'No todos.')
  await view.invoke('tab:list') // Ordered dispatch barrier.
  await view.stop()
  view = await boot()
  assert.deepEqual((await view.invoke('tab:list')).map((tab: any) => tab.conversationId), [undefined, second], 'Closed conversations must not reopen')
  // History resume without an explicit label must not overwrite the saved name.
  const resumed = await view.invoke('session:resume', { cwd: root, conversationId: first })
  await waitFrame(view.frames, view.events, f => f.channel === 'connection-state-changed' && f.args[0] === resumed && f.args[1].status === 'connected' && f.args[1].sessionId === first)
  assert.equal((await view.invoke('tab:list')).find((tab: any) => tab.id === resumed).sessionTitle, 'Named persistent conversation')
  assert.equal((await view.invoke('session:get-saved')).find((s: any) => s.conversationId === first).label, 'Named persistent conversation')
  assert.equal((await view.invoke('tab:list')).find((tab: any) => tab.id === resumed).label, '#4', 'Restoration must advance per-folder numbering')
  assert.notEqual(firstTab, secondTab)
  view.send('disconnect')
  assert.deepEqual(await view.invoke('tab:list'), [])
  await view.stop()
  view = await boot()
  assert.deepEqual(await view.invoke('tab:list'), [], 'Explicit disconnect must durably clear the open set')
  await view.stop()
})
