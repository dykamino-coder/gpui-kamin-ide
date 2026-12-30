import { afterEach, expect, it, vi } from 'vitest'
import type { BrowserWindow } from '@kaminide/host-compat'
import type { TabManager } from './main/tab-manager'
import type { Tab } from './main/tabs/tab'
import { FolderCatalog, readCatalogs } from './main/mcp/folder-catalog'
import { ToolViews } from './main/mcp/tool-views'
import type { McpServerState } from './main/mcp/transports/context'
import { SessionConnectors } from './session-connectors'

// No disk discovery, workspace or process. Keep the production folder and wire projections.
vi.mock('./main/mcp/executor', () => ({ setExternalMcpManager: vi.fn() }))
vi.mock('./main/mcp/manager', () => ({
  McpServerManager: class { catalog = vi.fn(); dispose() {} },
}))

const close: SessionConnectors[] = []
afterEach(() => { for (const connector of close.splice(0)) connector.dispose() })

function fixture() {
  const rows = new Map<string, Tab>()
  const tabs = {
    hooks: {},
    listTabs: () => [...rows.values()],
    getConnection: (id: string) => rows.get(id)?.connection,
    getTab: (id: string) => rows.get(id),
  } as unknown as TabManager
  const connectors = new SessionConnectors({} as BrowserWindow, tabs)
  close.push(connectors)
  function open(id: string, cwd: string, status = 'authenticated') {
    const sendRaw = vi.fn()
    const connection = { sendRaw, getExtendedState: () => ({ status }) }
    const tab = { id, connection, config: { cwd } } as unknown as Tab
    rows.set(id, tab)
    return { tab, sendRaw }
  }
  const servers = new Map<string, McpServerState>()
  const views = new ToolViews(servers, () => null)
  const read = vi.mocked(connectors.manager.catalog).mockImplementation(folder =>
    new FolderCatalog(views, { of: () => null }, folder))
  const publish = () => connectors.manager.onToolsChanged!(readCatalogs(views.all(), read).lookup)
  return { connectors, open, rows, tabs, servers, views, read, publish }
}

function peer(name: string): McpServerState {
  return {
    status: 'connected', config: { id: name, name, enabled: true, projectRoot: name },
    tools: ['find'], start: { stage: 'ready' },
    toolSchemas: new Map([['find', { name: 'find', description: name, inputSchema: { type: 'object' } }]]),
    resources: [{ uri: 'item', name }], resourceTemplates: [], prompts: [{ name: 'ask' }],
  } as unknown as McpServerState
}

it('reads only schemas on admission and registers the same tools before content on authentication', () => {
  const { open, connectors, tabs, servers, views } = fixture()
  const a = peer('a')
  const content = vi.fn(() => [])
  Object.defineProperty(a, 'resources', { get: content })
  servers.set('a', a)
  views.setScopes(new Map([['a', [a.config]]]), new Map())
  const schemas = tabs.hooks.getExternalToolSchemas!('a')
  expect(content).not.toHaveBeenCalled()
  expect(schemas).toEqual([{ name: 'find', description: 'a', inputSchema: { type: 'object' } }])
  const { tab, sendRaw } = open('1', 'a')
  connectors.offer(tab)
  expect(sendRaw.mock.calls.map(([frame]) => frame)).toEqual([
    { type: 'mcp:register-external-tools', tools: schemas, servers: [{ id: 'a', name: 'a', ok: true, stage: 'ready', tools: 1 }] },
    { type: 'mcp:register-external-content', resources: [], resourceTemplates: [], prompts: [expect.objectContaining({ serverId: 'a' })] },
  ])
})

it('reads each view once per publication and keeps two folders and the common view separate', () => {
  const { servers, views, read, open, publish, rows } = fixture()
  const a = peer('a'), b = peer('b')
  servers.set('a', a)
  servers.set('b', b)
  views.setScopes(new Map([['a', [a.config]], ['b', [b.config]]]), new Map())
  const first = open('1', 'a'), second = open('2', 'a'), other = open('3', 'b')
  const empty = open('4', 'other'), waiting = open('5', 'b', 'connecting')
  const visible = vi.spyOn(views, 'visible')
  publish()
  expect(read).toHaveBeenCalledTimes(3)
  expect(visible).toHaveBeenCalledTimes(3)
  expect(first.sendRaw.mock.calls).toEqual(second.sendRaw.mock.calls)
  for (const { tab, sendRaw } of [first, second, other]) {
    expect(sendRaw).toHaveBeenCalledTimes(2)
    expect(sendRaw.mock.calls[0]![0].tools[0].description).toBe(tab.config.cwd)
    expect(sendRaw.mock.calls[1]![0].resources[0].serverId).toBe(tab.config.cwd)
  }
  expect(waiting.sendRaw).not.toHaveBeenCalled()
  expect(empty.sendRaw.mock.calls).toEqual([
    [{ type: 'mcp:register-external-tools', tools: [], servers: [] }],
    [{ type: 'mcp:register-external-content', resources: [], resourceTemplates: [], prompts: [] }],
  ])
  rows.clear()
  publish()
  expect(first.sendRaw).toHaveBeenCalledTimes(2)
})

it('retains a failure with no tools and never sends a late offer to a replaced tab', () => {
  const { connectors, open, servers, views, publish } = fixture()
  const a = peer('a')
  a.status = 'error'
  a.start = { stage: 'spawn', failed: 'not installed' }
  a.tools = []
  servers.set('a', a)
  views.setScopes(new Map([['a', [a.config]]]), new Map())
  const old = open('1', 'a')
  const next = open('1', 'a')
  connectors.offer(old.tab)
  expect(old.sendRaw).not.toHaveBeenCalled()
  expect(next.sendRaw).not.toHaveBeenCalled()
  next.sendRaw.mockImplementationOnce(() => open('1', 'b'))
  publish()
  expect(next.sendRaw.mock.calls).toEqual([[{
    type: 'mcp:register-external-tools', tools: [],
    servers: [expect.objectContaining({ ok: false, reason: 'not installed' })],
  }]])
})
