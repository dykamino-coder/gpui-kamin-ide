import { expect, it, vi } from 'vitest'
const ipc = vi.hoisted(() => ({ emit: (..._args: unknown[]) => {} }))
vi.mock('vscode', () => ({}))
vi.mock('@kaminide/host-compat', () => ({ ipcMain: ipc }))
vi.mock('./main/tab-manager', () => ({}))
vi.mock('./main/config/store', () => ({}))
vi.mock('./main/ipc/sessions', () => ({}))
vi.mock('./main/ipc/config', () => ({}))
vi.mock('./main/ipc/tabs', () => ({}))
vi.mock('./main/ipc/skills-agents', () => ({}))
vi.mock('./main/ipc/hooks', () => ({}))
vi.mock('./main/ipc/logs', () => ({}))
vi.mock('./main/ipc/mcp', () => ({}))
vi.mock('./main/ipc/plugins', () => ({}))
vi.mock('./main/ipc/marketplaces', () => ({}))
vi.mock('./main/ipc/monitors', () => ({}))
vi.mock('./main/plugin-monitors', () => ({}))
vi.mock('./main/plugin-lsp', () => ({}))
vi.mock('./main/sync/sync-client', () => ({}))
vi.mock('./main/error-log', () => ({}))
vi.mock('./main/mcp/tools/ui-tools', () => ({}))
vi.mock('./main/notifications/toast-window', () => ({}))
vi.mock('./main/mcp/permission-manager', () => ({}))
vi.mock('./main/mcp/manager', () => ({}))
vi.mock('./main/mcp/executor', () => ({}))
vi.mock('./main/hooks/emit-bridge-event', () => ({}))
vi.mock('./main/ws/connection-manager', () => ({}))
vi.mock('./core-ipc', () => ({}))
vi.mock('./main/ipc/sync', () => ({}))
vi.mock('./incident-diagnostics', () => ({}))

import { BridgeHost } from './bridge-host'
import { NativeSubmissions } from './main/native-submissions'

type Frame = { channel: string; args: unknown[] }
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
    tabManager: { forgetTerminalView: vi.fn() },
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
