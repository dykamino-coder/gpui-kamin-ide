// Two chats call the same Streamable HTTP connector at once. The server asks
// each question on the stream of the call it answers, so each form names the
// chat of that call.
import { EventEmitter } from 'node:events'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, expect, it, vi } from 'vitest'
import type { BrowserWindow } from '@kaminide/host-compat'
import { executeTool, setExternalMcpManager } from './executor'
import { McpServerManager } from './manager'

const bus = vi.hoisted(() => ({ current: undefined as unknown as import('node:events').EventEmitter }))
vi.mock('vscode', () => ({}))
vi.mock('@kaminide/host-compat', () => ({ ipcMain: { on: (...a: [string, () => void]) => bus.current.on(...a), removeListener: (...a: [string, () => void]) => bus.current.removeListener(...a) } }))
vi.mock('./state-persistence', () => ({
  getMcpStore: () => ({ get: () => [], set: () => {} }), loadToolSchemaCache: () => ({}), saveToolSchemaCache: vi.fn(), toolSchemaKey: (key: string) => key,
}))
vi.mock('./own-connectors', () => ({ saveConnector: vi.fn(), removeConnector: vi.fn(), addConnector: vi.fn(), migrateLegacyConnectors: vi.fn(), isOwnConnector: () => true }))
vi.mock('./switched-off', () => ({ SwitchedOff: class { has() { return false } set() {} forget() {} } }))
vi.mock('./oauth-store', () => ({ migrateLegacyStore: () => 0, deleteTokens: vi.fn(), loadTokens: () => null }))
vi.mock('../hooks/emit-bridge-event', () => ({ emitBridgeHookEvent: vi.fn() }))
vi.mock('./discovery', () => ({ discoverPluginConfigs: vi.fn(async () => []), discoverOwnConnectors: vi.fn(async () => []), resolveEnvVars: (value: unknown) => value }))
import { discoverOwnConnectors } from './discovery'

const ends: Array<() => void> = []
afterEach(() => { ends.splice(0).forEach(end => end()) })

/** Answers each call of `ask` with what the person wrote in the form of that call. */
async function connector(): Promise<string> {
  const answers = new Map<unknown, (result: any) => void>()
  const server = http.createServer(async (req, res) => {
    let text = ''
    for await (const chunk of req) text += chunk
    const { id, method, params, result } = text ? JSON.parse(text) : {} as any
    const json = (body: object) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ jsonrpc: '2.0', id, ...body })) }
    if (!method) { answers.get(id)?.(result); res.statusCode = 202; return void res.end() }
    if (method === 'initialize') return json({ result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'zel', version: '1' } } })
    if (method === 'tools/list') return json({ result: { tools: [{ name: 'ask', inputSchema: { type: 'object' } }] } })
    if (method !== 'tools/call') return id === undefined ? (res.statusCode = 202, void res.end()) : json({ error: { code: -32601, message: 'unknown' } })
    res.setHeader('Content-Type', 'text/event-stream')
    const event = (message: object) => res.write(`data: ${JSON.stringify({ jsonrpc: '2.0', ...message })}\n\n`)
    const answer = new Promise<any>(resolve => answers.set(`q-${id}`, resolve))
    event({ id: `q-${id}`, method: 'elicitation/create', params: { message: `for ${params.arguments.who}` } })
    event({ id, result: { content: [{ type: 'text', text: (await answer).content.answer }] } })
    res.end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  ends.push(() => { server.closeAllConnections(); server.close() })
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`
}

it('a question on the stream of a call is of the chat that made the call, however many chats call the connector', async () => {
  bus.current = new EventEmitter()
  const send = vi.fn()
  vi.mocked(discoverOwnConnectors).mockResolvedValue([{ id: 'zel', name: 'zel', type: 'http', url: await connector(), enabled: true } as never])
  const manager = new McpServerManager({ isDestroyed: () => false, webContents: { send } } as unknown as BrowserWindow)
  ends.push(() => manager.dispose())
  setExternalMcpManager(manager)
  await manager.initAll()
  await vi.waitFor(() => expect(manager.externalServerOf('ask')).toBe('zel'))
  const calls = ['first', 'second'].map(tabId => executeTool('ask', { who: tabId }, { tabId } as never))
  const forms = () => send.mock.calls.filter(([channel]) => channel === 'mcp-elicitation-request').map(([, form]) => form)
  await vi.waitFor(() => expect(forms()).toHaveLength(2))
  expect(forms().map(({ tabId, message }) => [tabId, message]).sort()).toEqual([['first', 'for first'], ['second', 'for second']])
  for (const { requestId, tabId } of forms()) bus.current.emit(`mcp-elicitation-response:${requestId}`, {}, { action: 'accept', content: { answer: `${tabId} wrote` } })
  expect((await Promise.all(calls)).map(({ content }) => (content[0] as { text: string }).text)).toEqual(['first wrote', 'second wrote'])
})
