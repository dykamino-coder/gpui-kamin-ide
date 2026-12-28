// Local sockets only: exercise the actual request router, client pipeline and
// acknowledged outbox without launching a CLI, touching profiles or opening an IDE.
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { WebSocket, WebSocketServer } from 'ws'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { traceAnswered, traceEnd, traceStart } from '../../server/src/core/pty/mcp-trace'
import { PermissionManager } from '@kamin/bridge-host/main/mcp/permission-manager'
import { SessionTodos } from '@kamin/bridge-host/shared/session-todos'
import { McpResultOutbox } from '@kamin/bridge-client/host'
import { handleMcpCall, type McpCallCtx } from '../src/main/ws/mcp-call-ctx.test-support'
import { pendingMcpCalls, rejectAllPending, sendMcpCall, settleMcpResult } from '../../server/src/core/pty/session-mcp-call'
import { sendToClient, WS_SEND_MAX_BUFFER } from '../../server/src/core/pty/session-io'
import type { PtySession } from '../../server/src/core/types/pty'

vi.mock('vscode', () => ({}))
const execute = vi.hoisted(() => vi.fn())
vi.mock('@kamin/bridge-host/main/mcp/executor', () => ({ executeTool: execute }))
vi.mock('../../server/src/core/pty/session-input-coordinator', () => ({}))
vi.mock('../../server/src/core/logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn() }))

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  rejectAllPending('test cleanup')
  for (const cleanup of cleanups.splice(0)) await cleanup()
  vi.clearAllMocks()
})

async function loopback() {
  const listener = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(listener, 'listening')
  const address = listener.address()
  if (typeof address !== 'object' || !address) throw new Error('Missing loopback address')
  const port = address.port
  let client: WebSocket
  let server: WebSocket
  let dropAck = false
  let outcomes = 0
  const publish = vi.fn()
  const outbox = new McpResultOutbox(frame => {
    if (client.readyState !== WebSocket.OPEN || client.bufferedAmount + Buffer.byteLength(frame) > 4 * 1024 * 1024) return false
    client.send(frame)
    return true
  })
  const ctx = {
    window: { webContents: { send: publish } }, tabId: 'synthetic', conversationId: 'loopback',
    pendingMcpCalls: new Map(), pendingPermissions: new Map(),
    permissionMode: () => 'bypassPermissions', permissionManager: {},
    deliverResult: (outcome: Parameters<McpResultOutbox['deliver']>[1]) => outbox.deliver('s', outcome),
    reportDeliveryFailure: vi.fn(), denyMcp: vi.fn(), send: vi.fn(),
  } as unknown as McpCallCtx
  const session = { id: 's', mcpCallCount: 0, inputCount: 0, lastActivityAt: new Date() } as PtySession

  async function connect() {
    const accepted = once(listener, 'connection')
    client = new WebSocket(`ws://127.0.0.1:${port}`)
    ;[server] = await accepted as [WebSocket]
    session.ws = server
    server.on('message', (raw, binary) => {
      if (binary) return // Socket pressure fixture, never an MCP result.
      const outcome = JSON.parse(raw.toString())
      if (outcome.type === 'mcp:response') traceAnswered(outcome.requestId, outcome.timing)
      const accepted = settleMcpResult('s', outcome)
      outcomes++
      if (dropAck) { server.terminate(); return }
      server.send(JSON.stringify({ type: 'mcp:result-ack', requestId: outcome.requestId, accepted }))
    })
    client.on('message', raw => {
      const message = JSON.parse(raw.toString())
      if (message.type === 'mcp:call') void handleMcpCall(ctx, message)
      if (message.type === 'mcp:result-ack') outbox.acknowledge('s', message.requestId, message.accepted)
    })
    client.on('close', () => outbox.detach())
    await once(client, 'open')
    outbox.attach('s')
  }
  cleanups.push(async () => {
    outbox.dispose()
    client?.terminate()
    for (const socket of listener.clients) socket.terminate()
    await new Promise<void>(resolve => listener.close(() => resolve()))
  })
  await connect()
  return {
    session, ctx, publish, connect,
    get client() { return client }, get server() { return server },
    get outcomes() { return outcomes },
    set dropAck(value: boolean) { dropAck = value },
  }
}

describe('INC-2026-0080 local transport acceptance', () => {
  it('separates the permission card wait from a real TodoWrite across the socket', async () => {
    const { executeTool } = await vi.importActual<typeof import('@kamin/bridge-host/main/mcp/executor')>('@kamin/bridge-host/main/mcp/executor')
    execute.mockImplementationOnce(executeTool)
    const bridge = await loopback()
    bridge.ctx.todos = new SessionTodos()
    bridge.ctx.permissionMode = () => 'ask'
    bridge.ctx.permissionManager = new PermissionManager()
    const id = 'todo-trace'
    bridge.publish.mockImplementation((channel, _tab, payload) => {
      if (channel === 'permission-request' && payload.requestId === id) {
        setTimeout(() => bridge.ctx.pendingPermissions.get(id)?.('allow_once'), 35)
      }
    })
    const todos = [{ taskId: 'one', content: 'Verify', status: 'pending' }]
    traceStart(id, Date.now())
    const result = await sendMcpCall(bridge.session, 'TodoWrite', { todos }, undefined, id)
    const phases = traceEnd(id)
    expect(result).toMatchObject({ _meta: { 'bridge/userWaitMs': expect.any(Number) } })
    expect(JSON.parse(bridge.ctx.todos.json!)).toEqual(todos)
    expect(phases?.permissionWaitMs).toBeGreaterThanOrEqual(25)
    expect(phases?.taskHookMs).toBeUndefined()
    expect(phases?.clientQueuedMs).toBeGreaterThanOrEqual(0)
  })

  it('recovers a request after a genuinely paused socket drains, without reconnect', async () => {
    execute.mockResolvedValue({ content: [{ type: 'text', text: 'synthetic result' }] })
    const bridge = await loopback()
    bridge.client.pause()
    let frames = 0
    while (sendToClient(bridge.server, { type: 'session:output', data: 'x'.repeat(128 * 1024) })) {
      frames++
      if (frames > 1000) throw new Error('Socket never reached its bounded send budget')
    }
    expect(bridge.server.bufferedAmount).toBeLessThanOrEqual(WS_SEND_MAX_BUFFER)
    const start = Date.now()
    const result = sendMcpCall(bridge.session, 'Read', { padding: 'x'.repeat(128 * 1024) })
    expect([...pendingMcpCalls.values()][0]?.delivered).toBe(false)
    bridge.client.resume()
    await expect(result).resolves.toMatchObject({ content: [{ text: 'synthetic result' }] })
    expect(Date.now() - start).toBeLessThan(3000)
    await vi.waitFor(() => expect(bridge.ctx.pendingMcpCalls.size).toBe(0))
    expect(execute).toHaveBeenCalledOnce()
  })

  it('delivers a lone result after a paused receiver drains without waiting for the one-second ack retry', async () => {
    const bridge = await loopback()
    let started = 0
    execute.mockImplementationOnce(() => {
      bridge.server.pause()
      const padding = Buffer.alloc(128 * 1024)
      for (let i = 0; bridge.client.bufferedAmount <= 4 * 1024 * 1024; i++) {
        if (i > 256) { bridge.server.resume(); throw new Error('Client socket never filled') }
        bridge.client.send(padding)
      }
      started = performance.now()
      setTimeout(() => bridge.server.resume(), 45)
      return { content: [{ type: 'text', text: 'saved' }] }
    })
    const result = await sendMcpCall(bridge.session, 'TodoWrite', { todos: [] })
    expect(result).toMatchObject({ content: [{ text: 'saved' }] })
    expect(performance.now() - started).toBeLessThan(950)
    await vi.waitFor(() => expect(bridge.ctx.pendingMcpCalls.size).toBe(0))
    expect(bridge.outcomes).toBe(1)
    expect(execute).toHaveBeenCalledOnce()
  })

  it('returns a bounded correlated tool error for a large image result', async () => {
    execute.mockResolvedValue({ content: [{ type: 'image', mimeType: 'image/png', data: 'x'.repeat(6 * 1024 * 1024) }] })
    const bridge = await loopback()
    await expect(sendMcpCall(bridge.session, 'Read', {})).resolves.toMatchObject({ isError: true })
    await vi.waitFor(() => expect(bridge.ctx.pendingMcpCalls.size).toBe(0))
    expect(bridge.outcomes).toBe(1)
    expect(execute).toHaveBeenCalledOnce()
  })

  it('retains execution across reconnect and retransmits an outcome after a lost ack', async () => {
    let finish!: (value: unknown) => void
    execute.mockImplementation(() => new Promise(resolve => { finish = resolve }))
    const bridge = await loopback()
    const result = sendMcpCall(bridge.session, 'Write', {})
    await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce())
    let closed = once(bridge.client, 'close')
    bridge.server.terminate()
    await closed
    finish('synthetic write finished while disconnected')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(bridge.ctx.pendingMcpCalls.size).toBe(1)
    bridge.dropAck = true
    await bridge.connect()
    await expect(result).resolves.toBe('synthetic write finished while disconnected')
    if (bridge.client.readyState !== WebSocket.CLOSED) await once(bridge.client, 'close')
    bridge.dropAck = false
    await bridge.connect()
    await vi.waitFor(() => expect(bridge.ctx.pendingMcpCalls.size).toBe(0))
    expect(bridge.outcomes).toBe(2)
    expect(execute).toHaveBeenCalledOnce()
    expect(bridge.publish.mock.calls.filter(call => call[2]?.status === 'completed')).toHaveLength(1)
  })

  it('delivers concurrent file edits once and reads the resulting UTF-8 range', async () => {
    const { executeTool } = await vi.importActual<typeof import('@kamin/bridge-host/main/mcp/executor')>('@kamin/bridge-host/main/mcp/executor')
    execute.mockImplementation(executeTool)
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-edit-'))
    cleanups.push(() => fs.rm(dir, { recursive: true, force: true }))
    const file_path = path.join(dir, 'строки.txt')
    const bridge = await loopback()
    const call = (tool: string, args: Record<string, unknown>) => sendMcpCall(bridge.session, tool, { file_path, ...args })
    const lines = Array.from({ length: 12 }, (_, i) => 'значение [' + i + ']')
    const updated = lines.map(line => 'новое ' + line)
    await expect(call('Write', { content: lines.join('\r\n') })).resolves.toMatchObject({ content: [{ type: 'text' }] })
    const results = await Promise.all(lines.map((old_string, i) => call('Edit', { old_string, new_string: updated[i] })))
    for (const r of results) expect(r).toMatchObject({ content: [{ text: expect.stringContaining('updated successfully') }] })
    expect(await fs.readFile(file_path, 'utf8')).toBe(updated.join('\r\n'))
    await expect(call('Read', { offset: 11, limit: 2 })).resolves.toMatchObject({
      content: [{ text: '11\t' + updated[10] + '\n12\t' + updated[11] }],
    })
    await expect(call('Edit', { old_string: 'новое', new_string: 'ambiguous' })).resolves.toMatchObject({ isError: true })
    await vi.waitFor(() => expect(bridge.ctx.pendingMcpCalls.size).toBe(0))
    expect(execute).toHaveBeenCalledTimes(15)
    expect(bridge.outcomes).toBe(15)
  })

  it('edits separate notebook cells by the IDs returned by Read and rejects mismatched selectors', async () => {
    const { executeTool } = await vi.importActual<typeof import('@kamin/bridge-host/main/mcp/executor')>('@kamin/bridge-host/main/mcp/executor')
    execute.mockImplementation(executeTool)
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-notebook-'))
    cleanups.push(() => fs.rm(dir, { recursive: true, force: true }))
    const notebook_path = path.join(dir, 'ноутбук.ipynb')
    const cells = Array.from({ length: 12 }, (_, i) => ({
      id: 'row-' + i, cell_type: 'markdown', metadata: {}, source: ['initial'],
    }))
    await fs.writeFile(notebook_path, JSON.stringify({ cells, nbformat: 4, nbformat_minor: 5, metadata: {} }))
    const bridge = await loopback()
    const read = () => sendMcpCall(bridge.session, 'Read', { file_path: notebook_path })
    const change = (args: Record<string, unknown>) => sendMcpCall(bridge.session, 'NotebookEdit', { notebook_path, ...args })
    const before = await read()
    const ids = cells.map(c => c.id)
    for (const id of ids) expect(before).toMatchObject({ content: [{ text: expect.stringContaining('id=' + id + ' ---') }] })
    const results = await Promise.all(ids.map(cell_id => change({ cell_id, new_source: 'обновлено ' + cell_id })))
    for (const result of results) expect(result).toMatchObject({ content: [{ text: expect.stringContaining('Replaced cell') }] })
    await expect(change({ cell_id: ids[0], cell_number: 1, edit_mode: 'delete' })).resolves.toMatchObject({ isError: true })
    await expect(change({ cell_id: ids[0], edit_mode: 'delete' })).resolves.toMatchObject({
      content: [{ text: expect.stringContaining('Deleted markdown cell') }],
    })
    const after = await read()
    const saved = JSON.parse(await fs.readFile(notebook_path, 'utf8'))
    expect(saved.cells).toEqual(cells.slice(1).map(cell => ({ ...cell, source: ['обновлено ' + cell.id] })))
    expect(after).toMatchObject({ content: [{ text: expect.stringContaining('обновлено row-11') }] })
    await vi.waitFor(() => expect(bridge.ctx.pendingMcpCalls.size).toBe(0))
    expect(bridge.outcomes).toBe(16)
  })
})
