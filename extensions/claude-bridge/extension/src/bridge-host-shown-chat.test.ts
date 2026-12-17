import { expect, it, vi } from 'vitest'
const ipc = vi.hoisted(() => ({ emit: (..._args: unknown[]) => {}, hasHandler: (_channel: string) => true,
  invokeHandler: async (..._args: unknown[]): Promise<unknown> => ({}) }))
vi.mock('vscode', () => ({}))
vi.mock('@kaminide/host-compat', () => ({ ipcMain: ipc }))
vi.mock('@kamin/bridge-host/main/tab-manager', () => ({}))
vi.mock('@kamin/bridge-host/main/config/store', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/sessions', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/config', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/tabs', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/skills-agents', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/hooks', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/logs', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/mcp', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/plugins', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/marketplaces', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/monitors', () => ({}))
vi.mock('@kamin/bridge-host/main/plugin-monitors', () => ({}))
vi.mock('@kamin/bridge-host/main/plugin-lsp', () => ({}))
vi.mock('@kamin/bridge-host/main/sync/sync-client', () => ({}))
vi.mock('@kamin/bridge-host/main/error-log', () => ({}))
vi.mock('@kamin/bridge-host/main/mcp/tools/ui-tools', () => ({}))
vi.mock('@kamin/bridge-host/main/notifications/toast-window', () => ({}))
vi.mock('@kamin/bridge-host/main/mcp/permission-manager', () => ({}))
vi.mock('@kamin/bridge-host/main/mcp/manager', () => ({}))
vi.mock('@kamin/bridge-host/main/mcp/executor', () => ({}))
vi.mock('@kamin/bridge-host/main/hooks/emit-bridge-event', () => ({}))
vi.mock('@kamin/bridge-host/main/ws/kaminide-tab', () => ({}))
vi.mock('@kamin/bridge-host/core-ipc', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/sync', () => ({}))
vi.mock('@kamin/bridge-host/incident-diagnostics', () => ({}))

import { BridgeHost } from './bridge-host'
import { NativeSubmissions } from '@kamin/bridge-host/main/native-submissions'

// A chat page shows one chat. What it is sent at start and on a switch is that
// chat's: receipts of the other chats come when they are shown, and streams
// only the customize sections render never reach it.

type Frame = { kind?: string; channel: string; args: unknown[] }
type Internals = Pick<BridgeHost, 'broadcast'> & { onMessage(msg: unknown, source: unknown): Promise<void> }
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)) }

function chatHost() {
  const seen: Frame[] = []
  const view = { postMessage: async (frame: Frame) => { seen.push(frame); return true } }
  const shell = { postMessage: async (_frame: Frame) => true }
  const shellSeen: Frame[] = []
  shell.postMessage = async (frame: Frame) => { shellSeen.push(frame); return true }
  const host = Object.assign(Object.create(BridgeHost.prototype), {
    webviews: new Set([view, shell]),
    webviewRoles: new Map([[view, 'chat'], [shell, 'chat']]),
    shellViews: new WeakSet([shell]),
    resync: { isHidden: () => false, markStale: vi.fn(), setVisible: () => false },
    tabManager: { forgetTerminalView: vi.fn(), getConnection: () => undefined },
    event: { sender: 'sink' },
    invokeDiagnostics: { begin: () => ({ reply: async (send: () => Promise<unknown>) => { await send(); return 'sent' }, handler() {}, deferred() {} }) },
    deferredReplies: { reserve: () => ({}), isCurrent: () => true, release() {}, defer() {} },
  }) as unknown as Internals
  Object.assign(host, { submissions: new NativeSubmissions({
    storageDir: () => '', config: () => ({}), entries: () => [], chat: id => id,
    publish: (channel, ...args) => host.broadcast(channel, ...args),
    storage: { load: () => ({ submissions: [], consumedRows: [] }), save: () => {} },
  }) })
  const receipts = () => seen.filter(frame => frame.channel === 'session:submission' && (frame.args[1] as { id?: string })?.id)
    .map(frame => `${frame.args[0]}:${(frame.args[1] as { id: string }).id}`)
  return { host, view, seen, shellSeen, receipts }
}

function sendReceipts(host: Internals): void {
  for (const [tab, id] of [['shown', 's1'], ['other', 'o1'], ['other', 'o2'], ['third', 't1']])
    host.broadcast('session:submission', tab, { id, state: 'native', uuid: `u-${id}` })
}

it('a chat page that starts gets the receipts of the chat it shows, not of every chat', async () => {
  const f = chatHost()
  sendReceipts(f.host)
  await settle()
  f.seen.length = 0
  const emit = ipc.emit
  ipc.invokeHandler = async () => ({ config: {}, tabs: [], persisted: [], activeTabId: 'shown' })
  ipc.emit = () => {}
  try {
    await f.host.onMessage({ kind: 'invoke', id: 1, channel: 'view:start', args: [] }, f.view)
    await settle()
  } finally {
    ipc.emit = emit
  }
  expect(f.receipts()).toEqual(['shown:s1'])
})

it('a chat shown later gets its receipts with its history', async () => {
  const f = chatHost()
  sendReceipts(f.host)
  await settle()
  f.seen.length = 0
  await f.host.onMessage({ kind: 'send', channel: 'jsonl:request-replay', args: ['other'] }, f.view)
  await settle()
  expect(f.receipts()).toEqual(['other:o1', 'other:o2'])
})

it('the connector test log and log entries reach the browser shell but not a KaminIDE chat page', async () => {
  const f = chatHost()
  f.host.broadcast('mcp:test-log', 'server', 'line')
  f.host.broadcast('mcp:test-log-cleared', 'server')
  f.host.broadcast('logs:entry', { level: 'info', message: 'x' })
  f.host.broadcast('mcp-servers-changed', [])
  await settle()
  expect(f.seen.map(frame => frame.channel)).toEqual(['mcp-servers-changed'])
  expect(f.shellSeen.map(frame => frame.channel)).toEqual(['mcp:test-log', 'mcp:test-log-cleared', 'logs:entry', 'mcp-servers-changed'])
})
