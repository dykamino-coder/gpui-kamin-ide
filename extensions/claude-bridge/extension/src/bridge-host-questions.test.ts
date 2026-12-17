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

type Frame = { kind?: string; channel: string; args: unknown[] }
type HostInternals = Pick<BridgeHost, 'broadcast' | 'openQuestions'> & { onMessage(msg: unknown, source: unknown): Promise<void> }

// The real fan-out with one chat view; the constructor's startup stays out.
function chatHost(hidden = false) {
  const seen: Frame[] = []
  const stale = vi.fn()
  const view = { postMessage: async (frame: Frame) => { seen.push(frame); return true } }
  const host = Object.assign(Object.create(BridgeHost.prototype), {
    webviews: new Set([view]),
    webviewRoles: new Map([[view, 'chat']]),
    resync: { isHidden: () => hidden, markStale: stale, setVisible: () => false },
    tabManager: { forgetTerminalView: vi.fn(), getConnection: (id: string) => (id === 'tab' ? { replayJsonlToRenderer() {} } : undefined) },
    event: { sender: 'sink' },
  }) as unknown as HostInternals
  // The host's one ledger of what views show, kept in memory here.
  Object.assign(host, { submissions: new NativeSubmissions({
    storageDir: () => '', config: () => ({}), entries: () => [], chat: id => id,
    publish: (channel, ...args) => host.broadcast(channel, ...args),
    storage: { load: () => ({ submissions: [], consumedRows: [] }), save: () => {} },
  }) })
  const questions = () => seen.filter(frame => frame.channel === 'ask-user-question' || frame.channel === 'permission-request')
    .map(frame => (frame.args[1] as { requestId: string }).requestId)
  const reload = async () => {
    seen.length = 0
    await host.onMessage({ kind: 'send', channel: 'jsonl:request-replay', args: [] }, view)
    for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve))
  }
  return { host, view, seen, stale, questions, reload }
}

it('a reloaded chat gets back every question still waiting for its answer', async () => {
  const f = chatHost()
  f.host.broadcast('ask-user-question', 'tab', { requestId: 'color', question: 'Pick a color', options: ['Red', 'Blue'] })
  f.host.broadcast('permission-request', 'tab', { requestId: 'bash', toolName: 'Bash', input: {} })
  await f.reload()
  expect(f.questions()).toEqual(['color', 'bash'])
  expect(f.seen.find(frame => frame.channel === 'ask-user-question')!.args)
    .toEqual(['tab', { requestId: 'color', question: 'Pick a color', options: ['Red', 'Blue'] }])

  f.host.broadcast('ask-user-resolved', 'tab', { requestId: 'color' })
  await f.reload()
  expect(f.questions(), 'a settled question does not come back').toEqual(['bash'])

  f.host.broadcast('tab:closed', 'tab')
  await f.reload()
  expect(f.questions(), 'a closed tab has no questions left').toEqual([])
})

it('an answer on its way keeps the card away, and an undelivered answer brings it back', async () => {
  const f = chatHost()
  f.host.broadcast('ask-user-question', 'tab', { requestId: 'q', question: '?' })
  await f.host.onMessage({ kind: 'send', channel: 'ask-user-response', args: ['q', 'Red', 'tab'] }, f.view)
  await f.reload()
  expect(f.questions()).toEqual([])
  f.host.broadcast('question-undelivered', 'tab', { requestId: 'q', kind: 'askUser', reason: 'busy' })
  await f.reload()
  expect(f.questions()).toEqual(['q'])
})

it('a question sent while the chat was hidden is caught up when it is shown', async () => {
  const f = chatHost(true)
  f.host.broadcast('ask-user-question', 'tab', { requestId: 'q', question: '?' })
  expect(f.seen).toEqual([])
  expect(f.stale, 'the missed card makes the view stale').toHaveBeenCalledWith(f.view)
  expect(f.host.openQuestions().map(frame => frame.channel)).toEqual(['ask-user-question'])
})

it('a replay of one tab (tab switch) does not resend the questions', async () => {
  const f = chatHost()
  f.host.broadcast('ask-user-question', 'tab', { requestId: 'q', question: '?' })
  f.seen.length = 0
  await f.host.onMessage({ kind: 'send', channel: 'jsonl:request-replay', args: ['tab'] }, f.view)
  await new Promise(resolve => setImmediate(resolve))
  expect(f.questions()).toEqual([])
})

it('a page that starts gets back the questions right behind its start reply', async () => {
  const f = chatHost()
  Object.assign(f.host, {
    invokeDiagnostics: { begin: () => ({ reply: async (send: () => Promise<unknown>) => { await send(); return 'sent' }, handler() {}, deferred() {} }) },
    deferredReplies: { reserve: () => ({}), isCurrent: () => true, release() {}, defer() {} },
  })
  f.host.broadcast('ask-user-question', 'tab', { requestId: 'q', question: '?' })
  f.seen.length = 0
  const emitted: unknown[][] = []
  const emit = ipc.emit
  ipc.invokeHandler = async () => ({ config: {}, tabs: [], persisted: [], activeTabId: 'tab' })
  ipc.emit = (...args: unknown[]) => { emitted.push(args) }
  try {
    await f.host.onMessage({ kind: 'invoke', id: 1, channel: 'view:start', args: [] }, f.view)
    for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve))
  } finally {
    ipc.emit = emit
  }
  const reply = f.seen[0] as unknown as { kind: string; result: { replayingTabId?: string } }
  expect(reply.kind).toBe('invoke-reply')
  // The chat is told its tab's history is on its way, and the host sends it.
  expect(reply.result.replayingTabId).toBe('tab')
  expect(emitted.map(([channel, , tabId]) => [channel, tabId])).toEqual([['jsonl:request-replay', 'tab']])
  // The receipts and questions wait until its local copy is painted…
  expect(f.questions()).toEqual([])
  ;(emitted[0]![1] as { replay: (tabId: string, painted: boolean) => void }).replay('tab', true)
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve))
  // …and then come, once.
  expect(f.questions()).toEqual(['q'])
})