import { expect, it, vi } from 'vitest'
const ipc = vi.hoisted(() => ({ emit: (..._args: unknown[]) => {}, hasHandler: (_channel: string) => true,
  invokeHandler: async (..._args: unknown[]): Promise<unknown> => ({}) }))
vi.mock('vscode', () => ({}))
vi.mock('@kaminide/host-compat', () => ({ ipcMain: ipc }))

import { pageHostOf, settle, submissionsFor } from './bridge-host.test-support'
import { clearDisplayedTab, getDisplayedTab, reportDisplayedTab } from './displayed-tab'
import type { PageHost } from './page-host'

// A chat page shows one chat. What it is sent at start and on a switch is that
// chat's: receipts of the other chats come when they are shown, and streams
// only the customize sections render never reach it.

async function chatHost() {
  const { host, attach, file } = pageHostOf()
  const { seen, say } = attach()
  const { seen: shellSeen } = attach('chat', { shell: true })
  file({ submissions: await submissionsFor((channel, ...args) => host.broadcast(channel, ...args)) })
  const receipts = () => seen.filter(frame => frame.channel === 'session:submission' && (frame.args[1] as { id?: string })?.id)
    .map(frame => `${frame.args[0]}:${(frame.args[1] as { id: string }).id}`)
  return { host, seen, say, shellSeen, receipts }
}

function sendReceipts(host: PageHost): void {
  for (const [tab, id] of [['shown', 's1'], ['other', 'o1'], ['other', 'o2'], ['third', 't1']])
    host.broadcast('session:submission', tab, { id, state: 'native', uuid: `u-${id}` })
}

it('a chat page that starts gets the receipts of the chat it shows, not of every chat', async () => {
  const f = await chatHost()
  sendReceipts(f.host)
  await settle()
  f.seen.length = 0
  const emit = ipc.emit
  ipc.invokeHandler = async () => ({ config: {}, tabs: [], persisted: [], activeTabId: 'shown' })
  ipc.emit = () => {}
  try {
    await f.say({ kind: 'invoke', id: 1, generation: 'doc', channel: 'view:start', args: [] })
    await settle()
  } finally {
    ipc.emit = emit
  }
  expect(f.receipts()).toEqual(['shown:s1'])
})

it('a chat shown later gets its receipts with its history', async () => {
  const f = await chatHost()
  sendReceipts(f.host)
  await settle()
  f.seen.length = 0
  await f.say({ kind: 'send', channel: 'jsonl:request-replay', args: ['other'] })
  await settle()
  expect(f.receipts()).toEqual(['other:o1', 'other:o2'])
})

it('the connector test log and log entries reach the browser shell but not a KaminIDE chat page', async () => {
  const f = await chatHost()
  f.host.broadcast('mcp:test-log', 'server', 'line')
  f.host.broadcast('mcp:test-log-cleared', 'server')
  f.host.broadcast('logs:entry', { level: 'info', message: 'x' })
  f.host.broadcast('mcp-servers-changed', [])
  await settle()
  expect(f.seen.map(frame => frame.channel)).toEqual(['mcp-servers-changed'])
  expect(f.shellSeen.map(frame => frame.channel)).toEqual(['mcp:test-log', 'mcp:test-log-cleared', 'logs:entry', 'mcp-servers-changed'])
})

it('the host knows which chat is on the screen while one chat page is left', () => {
  clearDisplayedTab()
  const { attach } = pageHostOf()
  const first = attach(), second = attach()
  attach('customize')
  reportDisplayedTab('shown')
  first.dispose()
  expect(getDisplayedTab(), 'the other page still shows it').toBe('shown')
  second.dispose()
  expect(getDisplayedTab(), 'a section without a transcript shows no chat').toBeNull()
})
