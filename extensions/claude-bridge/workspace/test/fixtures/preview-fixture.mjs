import assert from 'node:assert/strict'
import { homeEnvironment } from '../../../packages/test-support/home-env.mjs'
import { fork } from 'node:child_process'
import { once, EventEmitter } from 'node:events'
import { createServer } from 'node:http'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'

const cleanups = new Map()

export async function previewFixture(t, { sampleMemory = false, persistentAuth = false, conversations = false, holdSync = false, filePanel = false, terminals = false, prepare, onDelete, onHooks, onTranscripts, onAdmin, onSync, registry = false, httpProxy, opening } = {}) {
  const base = process.env.BRIDGE_PREVIEW_ROOT || os.tmpdir()
  const root = await fs.mkdtemp(path.join(base, 'bridgeweb-acc-preview-'))
  const cleanup = []
  cleanups.set(root, cleanup)
  t.after(async () => {
    const errors = []
    for (const dispose of cleanup.reverse()) { try { await dispose() } catch (error) { errors.push(error) } }
    cleanups.delete(root)
    if (errors.length) throw new AggregateError(errors, 'Preview fixture cleanup failed')
  })
  const home = path.join(root, 'home'), tmp = path.join(root, 'tmp')
  await Promise.all([fs.mkdir(home), fs.mkdir(tmp)])
  cleanup.push(async () => {
    assert.equal(path.dirname(root), path.resolve(base))
    assert.ok(path.basename(root).startsWith('bridgeweb-acc-preview-'))
    await fs.rm(root, { recursive: true })
  })
  await prepare?.({ root, home, tmp })
  const heldSync = []
  let syncArrived
  const syncPending = new Promise(resolve => { syncArrived = resolve })
  const reply = res => { res.setHeader('Content-Type', 'application/json'); res.end('{"ok":true}') }
  const http = createServer((req, res) => {
    if (onAdmin && ['/api/bridge-version', '/api/dashboard/tokens', '/api/dashboard/tokens/resolve', '/pending'].includes(req.url))
      return onAdmin(req, res)
    if (onSync && req.url.startsWith('/api/sync/')) return onSync(req, res)
    req.resume()
    if (onTranscripts && req.url.startsWith('/api/dashboard/transcripts')) return onTranscripts(req, res)
    if (onHooks && req.url.startsWith('/api/hooks/')) return onHooks(req, res)
    if (onDelete && req.method === 'DELETE' && req.url.startsWith('/api/conversations/')) return onDelete(req, res)
    if (holdSync && /^\/api\/sync\/[a-f0-9]{16}\/user$/.test(req.url)) { heldSync.push(res); syncArrived(); return }
    reply(res)
  })
  const ws = new WebSocketServer({ server: http })
  await new Promise(resolve => http.listen(0, '127.0.0.1', resolve))
  let peer, id = 0
  let conversation = 0
  const peers = new Map()
  const frames = [], events = new EventEmitter()
  ws.on('connection', socket => {
    peer = socket
    socket.once('close', () => events.emit('disconnected'))
    let sessionId = 'preview-session'
    socket.on('message', raw => {
      const frame = JSON.parse(raw.toString())
      frames.push(frame); events.emit('frame')
      if (['session:create', 'session:resume'].includes(frame.type)) {
        const conversationId = frame.conversationId || (conversations ? `00000000-0000-4000-8000-${String(++conversation).padStart(12, '0')}` : undefined)
        sessionId = conversationId || 'preview-session'
        const { delay = 0, ...fields } = opening?.() ?? {} // how the server opens the chat
        const open = () => {
          socket.send(JSON.stringify({ type: 'session:created', sessionId, ...fields }))
          if (!conversations) return
          peers.set(conversationId, socket)
          events.emit('attached')
          socket.once('close', () => { if (peers.get(conversationId) === socket) peers.delete(conversationId) })
          socket.send(JSON.stringify({ type: 'session:conversation-id', conversationId }))
        }
        if (delay) setTimeout(open, delay)
        else open()
      }
      if (frame.type === 'mcp:response' || frame.type === 'mcp:denied') socket.send(JSON.stringify({ type: 'mcp:result-ack', sessionId, requestId: frame.requestId, accepted: true }))
    })
  })
  cleanup.push(async () => {
    for (const client of ws.clients) client.terminate()
    for (const response of heldSync.splice(0)) reply(response)
    await new Promise(resolve => ws.close(() => resolve()))
    await new Promise(resolve => http.close(() => resolve()))
  })
  async function boot() {
    const child = fork(fileURLToPath(new URL('./preview-child.cjs', import.meta.url)), [root, `ws://127.0.0.1:${http.address().port}`], {
      cwd: tmp, execArgv: sampleMemory ? ['--expose-gc'] : [], stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: { PATH: process.env.PATH, USER: 'fixture user', USERDOMAIN: 'test domain', ...homeEnvironment(home), TMPDIR: tmp, TEMP: tmp, TMP: tmp,
        ...(httpProxy ? { HTTP_PROXY: httpProxy, NODE_USE_ENV_PROXY: '1', NO_PROXY: '127.0.0.1' } : {}),
        TEST_PERSISTENT_AUTH: persistentAuth ? '1' : '',
        TEST_MCP_REGISTRY: registry ? '1' : '',
        TEST_TERMINALS: terminals ? '1' : '',
        TEST_FILE_PANEL: filePanel ? '1' : '', KAMIN_CACHE_DIR: path.join(root, 'cache'), KAMIN_DISABLE_EXTERNAL_MCP: '1' },
    })
    // Output is deliberately consumed without printing shared runtime payloads.
    // Only a child that dies before it is ready reports the tail of its stderr: its own startup error.
    let startupError = '', started = false
    child.stdout.resume()
    child.stderr.on('data', chunk => { if (!started) startupError = (startupError + chunk).slice(-2000) })
    const exited = once(child, 'exit')
    const stop = async (crash = false) => {
      if (child.exitCode !== null || child.signalCode !== null) return
      if (crash) { child.kill('SIGKILL'); await exited; return }
      if (child.connected) child.send('shutdown')
      let forced = false
      try { await Promise.race([exited, new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error('Preview child shutdown timeout')), 5000); timer.unref() })]) }
      catch { forced = true; child.kill(); await exited }
      const [code, signal] = await exited
      return { code, signal, forced }
    }
    cleanup.push(stop)
    // A child that fails or exits says so at once instead of leaving a bare 15 s abort.
    const [ready] = await Promise.race([
      once(child, 'message', { signal: AbortSignal.timeout(15000) }).finally(() => { started = true })
        .catch(error => { throw error?.name === 'AbortError' ? new Error('Preview child was not ready within 15 s') : error }),
      exited.then(([code, signal]) => started ? new Promise(() => {}) : Promise.reject(new Error(`Preview child exited before it was ready (${code ?? signal}): ${startupError.trim()}`))),
    ])
    if (ready.failed) throw new Error(`Preview child failed to start: ${ready.failed}`)
    async function memory() {
      assert.ok(sampleMemory && !filePanel, 'Memory sampling needs a dedicated fixture IPC channel')
      const pending = once(child, 'message', { signal: AbortSignal.timeout(5000) })
      child.send('fixture-memory')
      const [{ memory }] = await pending
      assert.ok(memory.heapUsed > 0 && memory.rss > 0)
      return memory
    }
    return { origin: ready.origin, stop, memory, log: () => child.send('fixture-log'), async waitForDetach() {
      assert.ok(filePanel)
      const [message] = await once(child, 'message', { signal: AbortSignal.timeout(5000) })
      assert.equal(message.detached, true)
    } }
  }
  let runtime = await boot()
  async function wait(predicate) {
    const signal = AbortSignal.timeout(15000)
    for (;;) {
      const match = frames.find(predicate)
      if (match) return match
      await once(events, 'frame', { signal })
    }
  }
  async function callTool(toolName, input, conversationId) {
    const requestId = `preview-${++id}`
    const socket = conversationId === undefined ? peer : peers.get(conversationId)
    assert.ok(socket, 'Synthetic upstream needs an established session')
    socket.send(JSON.stringify({ type: 'mcp:call', requestId, toolName, input }))
    return wait(frame => (frame.type === 'mcp:response' || frame.type === 'mcp:denied') && frame.requestId === requestId)
  }
  async function tool(toolName, input, conversationId) {
    const result = await callTool(toolName, input, conversationId)
    assert.equal(result.type, 'mcp:response')
    assert.equal(result.isError, undefined)
    assert.equal(result.result?.isError, undefined, 'Shared MCP handler must succeed')
    return result
  }
  async function waitForSync() {
    await Promise.race([syncPending, new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error('Initial user sync did not arrive')), 15000); timer.unref()
    })])
  }
  return { root, get origin() { return runtime.origin }, wait, tool, callTool, waitForSync,
    async openPage(page) {
      await page.goto(runtime.origin)
      // /auth/session may finish after load. The form starts hidden even for a
      // signed-out page, and restart can invalidate a previous browser cookie.
      const login = page.locator('#workspace-token')
      // An empty tablist has no height. Its adjacent button always has one.
      const sessions = page.getByRole('button', { name: 'New session', exact: true })
      await login.or(sessions).filter({ visible: true }).first().waitFor()
      if (await login.isVisible()) {
        await login.fill('synthetic-preview-token')
        await page.getByRole('button', { name: 'Sign in', exact: true }).click()
      }
      await sessions.waitFor()
    },
    memory() { return runtime.memory() },
    log() { runtime.log() },
    waitForDetach() { return runtime.waitForDetach() },
    async releaseSync() {
      await waitForSync()
      holdSync = false
      for (const response of heldSync.splice(0)) reply(response)
    },
    async waitForPeer(id) {
      const signal = AbortSignal.timeout(5000)
      while (peers.get(id)?.readyState !== 1) await once(events, 'attached', { signal })
    },
    connections() { return ws.clients.size },
    async waitForConnections(n) {
      const signal = AbortSignal.timeout(10000)
      while (ws.clients.size > n) await once(events, 'disconnected', { signal })
      assert.equal(ws.clients.size, n)
    },
    receivedFrames() { return structuredClone(frames) },
    send(conversationId, frame) { assert.ok(peers.has(conversationId)); peers.get(conversationId).send(JSON.stringify(frame)) },
    async restart(crash = false) { await runtime.stop(crash); runtime = await boot() },
    async shutdown() { return await runtime.stop() },
  }
}

export async function remoteFixture(t, root, options) {
  const { startRemote } = await import('../../acceptance/preview-remote.mjs')
  const remote = await startRemote(root, options)
  cleanups.get(root).push(remote.close)
  return remote
}
