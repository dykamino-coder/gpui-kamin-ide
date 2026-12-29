import { expect, it, vi } from 'vitest'
const ipc = vi.hoisted(() => ({ emitted: [] as unknown[][], emit: (...args: unknown[]) => { ipc.emitted.push(args) } }))
vi.mock('vscode', () => ({}))
vi.mock('@kaminide/host-compat', () => ({ ipcMain: ipc }))

import type { ViewOptions, WebviewRole } from './attached-views'
import { pageHostOf, settle, type TestFrame } from './bridge-host.test-support'
import { PageHost } from './page-host'

// At start every Bridge panel got every transcript: each page asks for a replay
// when it loads, the answer went to all six conversation panels (36 copies),
// the five tools panels kept a slice of what they got whole, and pages still
// loading were posted to until KaminIDE's per-panel quota refused everything.

/** The folder switch reaches the pages through the embedder's own hook. */
class Host extends PageHost { switchFolder(): void { this.folderChanged() } }

function host() {
  const f = pageHostOf<Host>({ Host })
  f.host.catchUpFrames = () => []
  const pages = new Map<string, ReturnType<typeof f.attach>>()
  /** Attaches a page and gives it a name. */
  const page = (name: string, role: WebviewRole, options?: ViewOptions) => {
    const attached = f.attach(role, options)
    pages.set(name, attached)
    return attached
  }
  const seen = { get: (name: string): TestFrame[] => pages.get(name)!.seen }
  return { bridge: f.host, seen, page, changeFolder: () => f.host.switchFolder() }
}

const transcript = [
  { type: 'assistant', uuid: 'a1', message: { content: [{ type: 'text', text: 'prose '.repeat(10_000) }] } },
  { type: 'assistant', uuid: 'a2', message: { content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/f' } }] } },
  { type: 'user', uuid: 'u1', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'R'.repeat(100_000) }] } },
]

it('a replay goes to the page that asked, not to every panel', async () => {
  const f = host()
  const chat = f.page('chat', 'chat')
  f.page('tools', 'tools')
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
  f.page('second', 'chat')
  f.page('chat', 'chat')
  f.page('plan', 'tools')
  f.page('usage', 'tools')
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
  const chat = f.page('chat', 'chat')
  const tools = f.page('tools', 'tools')
  const text = 'я'.repeat(400_000) + ' Task #42 created successfully'
  const image = { type: 'image', source: { data: 'A'.repeat(40_000) } }
  const content = [{ type: 'text', text }, image]
  const row = { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', content }] } }
  f.bridge.catchUpSink([chat.view, tools.view] as never)('jsonl-entries', 'tab', [row])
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
  f.page('chat', 'chat')
  f.page('agents', 'tools', { agents: true })
  f.page('plan', 'tools')
  f.bridge.broadcast('jsonl-subagent-entries', 'tab', 'worker', transcript, 'agent-1')
  await settle()
  const count = (name: string) => f.seen.get(name)!.filter((m) => m.channel === 'jsonl-subagent-entries').length
  expect([count('chat'), count('agents'), count('plan')]).toEqual([1, 1, 0])
})

it('a page still loading is sent nothing; its first message gets it one catch-up', async () => {
  const f = host()
  const tools = f.page('tools', 'tools', { untilReady: true })
  f.bridge.broadcast('jsonl-entries', 'tab', transcript)
  f.bridge.broadcast('tab:switched', 'tab', 2, 1)
  await settle()
  expect(f.seen.get('tools')).toEqual([])
  tools.say({ kind: 'send', channel: 'session:warm', args: [] })
  await settle()
  const channels = f.seen.get('tools')!.map((m) => m.channel)
  expect(channels).toEqual(['tab:list-changed', 'tab:switched'])
  // Ready from now on: live frames flow.
  f.bridge.broadcast('session:title', 'tab', 'Now')
  await settle()
  expect(f.seen.get('tools')!.at(-1)!.channel).toBe('session:title')
})

it.each(['chat', 'tools'] as const)('coalesces folder switches until the %s page listens', async role => {
  const f = host()
  const view = f.page(role, role, { untilReady: true })
  for (let i = 0; i < 2; i++) {
    f.changeFolder()
    f.bridge.setWebviewVisible(view.view as never, true)
  }
  await settle()
  expect(f.seen.get(role)).toEqual([])
  view.say({ kind: 'send', channel: 'session:warm', args: [] })
  view.say({ kind: 'send', channel: 'session:warm', args: [] })
  await settle()
  expect(f.seen.get(role)).toEqual([{ kind: 'event', channel: 'workspace:folder-changed', args: [2] }])
  f.changeFolder()
  await settle()
  expect(f.seen.get(role)?.map(m => m.args)).toEqual([[2], [3]])
})

it('leaves the page of one chat alone when another folder is opened', async () => {
  const f = host()
  f.page('window', 'chat')
  f.page('one', 'chat', { one: { chat: () => 'tab' } })
  f.changeFolder()
  await settle()
  expect(f.seen.get('window').map(m => m.channel)).toEqual(['workspace:folder-changed'])
  expect(f.seen.get('one')).toEqual([])
})

it('defers a hidden page to reveal and forgets a disposed loading page', async () => {
  const f = host()
  const live = f.page('live', 'tools', { untilReady: true })
  const gone = f.page('gone', 'tools', { untilReady: true })
  f.bridge.setWebviewVisible(live.view as never, false)
  f.changeFolder()
  gone.dispose()
  live.say({ kind: 'send', channel: 'session:warm', args: [] })
  await settle()
  expect(f.seen.get('live')).toEqual([])
  expect(f.seen.get('gone')).toEqual([])
  f.bridge.setWebviewVisible(live.view as never, true)
  f.bridge.setWebviewVisible(live.view as never, true)
  await settle()
  expect(f.seen.get('live')?.map(m => m.args)).toEqual([[1]])
})
