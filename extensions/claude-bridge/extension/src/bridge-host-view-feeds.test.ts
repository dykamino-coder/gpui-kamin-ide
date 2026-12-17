import { expect, it, vi } from 'vitest'
const ipc = vi.hoisted(() => ({ emitted: [] as unknown[][], emit: (...args: unknown[]) => { ipc.emitted.push(args) } }))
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
import { FolderChanges } from '@kamin/bridge-host/folder-change'

// At start every Bridge panel got every transcript: each page asks for a replay
// when it loads, the answer went to all six conversation panels (36 copies),
// the five tools panels kept a slice of what they got whole, and pages still
// loading were posted to until KaminIDE's per-panel quota refused everything.

type Frame = { kind?: string; channel: string; args: unknown[] }
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve)) }

function host() {
  const seen = new Map<string, Frame[]>()
  const view = (name: string) => {
    seen.set(name, [])
    let listener: ((msg: unknown) => void) | undefined
    return {
      name,
      postMessage: async (frame: Frame) => (seen.get(name)!.push(frame), true),
      onDidReceiveMessage: (fn: (msg: unknown) => void) => { listener = fn; return { dispose() {} } },
      say: (msg: unknown) => listener?.(msg),
    }
  }
  const bridge = Object.assign(Object.create(BridgeHost.prototype), {
    webviews: new Set(),
    webviewRoles: new Map(),
    disposed: false,
    sink: {},
    folderChanges: new FolderChanges(),
    invokeDiagnostics: { attach() {}, detach() {}, setHidden() {} },
    resync: { isHidden: () => false, markStale: vi.fn(), setVisible: () => false, forget() {} },
    tabManager: {
      forgetTerminalView: vi.fn(),
      tabListSnapshot: () => ({ revision: 1, tabs: [] }),
      activeSwitch: () => ({ tabId: 'tab', seq: 1, generation: 1 }),
    },
    event: { sender: 'sink' },
  }) as BridgeHost & { catchUpFrames?: () => Frame[] }
  bridge.catchUpFrames = () => []
  return { bridge, seen, view }
}

const transcript = [
  { type: 'assistant', uuid: 'a1', message: { content: [{ type: 'text', text: 'prose '.repeat(10_000) }] } },
  { type: 'assistant', uuid: 'a2', message: { content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/f' } }] } },
  { type: 'user', uuid: 'u1', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'R'.repeat(100_000) }] } },
]

it('a replay goes to the page that asked, not to every panel', async () => {
  const f = host()
  const chat = f.view('chat'), tools = f.view('tools')
  f.bridge.attach(chat as never, 'chat')
  f.bridge.attach(tools as never, 'tools')
  ipc.emitted.length = 0
  chat.say({ kind: 'send', channel: 'jsonl:request-replay', args: [] })
  await settle()
  const [channel, event] = ipc.emitted.find(([c]) => c === 'jsonl:request-replay')! as [string, { to: (c: string, ...a: unknown[]) => void }]
  expect(channel).toBe('jsonl:request-replay')
  event.to('jsonl-entries', 'tab', transcript)
  await settle()
  expect(f.seen.get('chat')!.filter((m) => m.channel === 'jsonl-entries')).toHaveLength(1)
  expect(f.seen.get('tools')!.filter((m) => m.channel === 'jsonl-entries')).toHaveLength(0)
})

it('projects each role once and keeps full tool bodies out of the chat transport', async () => {
  const f = host()
  const chat = f.view('chat'), plan = f.view('plan'), usage = f.view('usage')
  f.bridge.attach(f.view('second') as never, 'chat')
  f.bridge.attach(chat as never, 'chat')
  f.bridge.attach(plan as never, 'tools')
  f.bridge.attach(usage as never, 'tools')
  f.bridge.broadcast('jsonl-entries', 'tab', transcript)
  await settle()
  const got = (name: string) => f.seen.get(name)!.find((m) => m.channel === 'jsonl-entries')!
  const rows = got('chat').args[1] as typeof transcript
  expect(rows).toBe(got('second').args[1])
  expect(rows.slice(0, 2)).toEqual(transcript.slice(0, 2))
  expect(rows[2]?.message.content[0]).toMatchObject({ content: 'R'.repeat(16_384), _fullLen: 100_000 })
  expect(transcript[2]?.message.content[0]).toMatchObject({ content: 'R'.repeat(100_000) })
  // Computed once: both panels get the same projected batch.
  expect(got('plan').args[1]).toBe(got('usage').args[1])
  const slim = got('plan').args[1] as Array<{ uuid: string }>
  expect(slim.map((entry) => entry.uuid)).toEqual(['a2', 'u1'])
  expect(JSON.stringify(got('plan')).length).toBeLessThan(1024)
})

it('keeps late task notifications for tools and images intact across catch-up', async () => {
  const f = host()
  const chat = f.view('chat'), tools = f.view('tools')
  f.bridge.attach(chat as never, 'chat')
  f.bridge.attach(tools as never, 'tools')
  const text = 'я'.repeat(400_000) + ' Task #42 created successfully'
  const image = { type: 'image', source: { data: 'A'.repeat(40_000) } }
  const content = [{ type: 'text', text }, image]
  const row = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', content }] } }
  f.bridge.catchUpSink([chat, tools] as never)('jsonl-entries', 'tab', [row])
  await settle()
  const result = (name: string) => {
    const batch = f.seen.get(name)!.find(m => m.channel === 'jsonl-entries')!.args[1] as typeof row[]
    return batch[0]!.message.content[0]!
  }
  expect(result('chat')).toMatchObject({ _fullLen: text.length, content: [{ text: text.slice(0, 16_384) }, image] })
  expect(result('tools').content[0]).toMatchObject({ text })
  expect(content[0]).toMatchObject({ text })
})

it('subagent transcripts go to the chat and the Agents panel only', async () => {
  const f = host()
  const chat = f.view('chat'), agents = f.view('agents'), plan = f.view('plan')
  f.bridge.attach(chat as never, 'chat')
  f.bridge.attach(agents as never, 'tools', { agents: true })
  f.bridge.attach(plan as never, 'tools')
  f.bridge.broadcast('jsonl-subagent-entries', 'tab', 'worker', transcript, 'agent-1')
  await settle()
  const count = (name: string) => f.seen.get(name)!.filter((m) => m.channel === 'jsonl-subagent-entries').length
  expect([count('chat'), count('agents'), count('plan')]).toEqual([1, 1, 0])
})

it('a page still loading is sent nothing; its first message gets it one catch-up', async () => {
  const f = host()
  const tools = f.view('tools')
  f.bridge.attach(tools as never, 'tools', { untilReady: true })
  f.bridge.broadcast('jsonl-entries', 'tab', transcript)
  f.bridge.broadcast('tab:switched', 'tab', 2, 1)
  await settle()
  expect(f.seen.get('tools')).toEqual([])
  tools.say({ kind: 'send', channel: 'tree:request', args: [] })
  await settle()
  const channels = f.seen.get('tools')!.map((m) => m.channel)
  expect(channels).toEqual(['tab:list-changed', 'tab:switched'])
  // Ready from now on: live frames flow.
  f.bridge.broadcast('session:title', 'tab', 'Now')
  await settle()
  expect(f.seen.get('tools')!.at(-1)!.channel).toBe('session:title')
})
