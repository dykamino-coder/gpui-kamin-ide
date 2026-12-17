import { expect, it, vi } from 'vitest'
const ipc = vi.hoisted(() => ({ emit: (..._args: unknown[]) => {} }))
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

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach } from 'vitest'
import { BridgeHost } from './bridge-host'
import { NativeSubmissions } from '@kamin/bridge-host/main/native-submissions'
import { joinParts } from '@kamin/bridge-browser-client/parts'

// A receipt tells a page that a message moved on; it does not carry the
// message. Before, every receipt echoed the full text, and a KaminIDE page
// takes at most 1 MiB in one post: a 4.6 MiB message's refusal was dropped
// ("pending message quota") and its row stayed Queued forever.

type Frame = { kind?: string; channel: string; args: unknown[] }
let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'host-receipts-'))
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve)) }

function host(partedPosts = false, storage?: ConstructorParameters<typeof NativeSubmissions>[0]['storage']) {
  const page: Frame[] = []
  const posts: unknown[] = []
  const view = { postMessage: async (frame: Frame) => (posts.push(frame), page.push(frame), true) }
  const bridge = Object.assign(Object.create(BridgeHost.prototype), {
    webviews: new Set([view]),
    webviewRoles: new Map([[view, 'chat']]),
    partedPosts,
    resync: { isHidden: () => false, markStale: vi.fn(), setVisible: () => false },
    tabManager: { forgetTerminalView: vi.fn() },
    event: { sender: 'sink' },
  }) as unknown as Pick<BridgeHost, 'broadcast' | 'catchUpFrames' | 'catchUpSink' | 'sendTo'> & { submissions: NativeSubmissions }
  bridge.submissions = new NativeSubmissions({
    storage,
    storageDir: () => dir,
    config: () => ({ serverUrl: 'ws://synthetic.invalid', token: 'synthetic-not-a-credential' }),
    publish: (channel, ...args) => bridge.broadcast(channel, ...args),
    entries: () => [],
    chat: (id) => id,
  })
  return { bridge, page, posts, view }
}

it('rejects a stale refusal before it can put a delivered prompt back in the draft', async () => {
  const f = host()
  const observe = vi.fn()
  Object.assign(f.bridge, { drafts: { observe } })
  const update = (tab: string, data: object) => f.bridge.broadcast('session:submission', tab, { id: 'm', ...data })
  update('sent', { state: 'read', committed: true })
  update('other', { state: 'sending' })
  observe.mockClear()
  const refusal = { state: 'cancelled', rejected: true, text: 'same prompt' }
  update('sent', refusal)
  update('other', refusal)
  await settle()
  expect(observe.mock.calls.map(([frame]) => frame.args[0])).toEqual(['other'])
  const receipts = f.bridge.catchUpFrames({ receipts: 'sent' })
  expect(receipts).toHaveLength(1)
  expect(receipts[0].args[1]).toMatchObject({ state: 'read', committed: true, snapshot: true })
  expect(f.page.filter(frame => frame.channel === 'session:submission' && frame.args[0] === 'sent')).toHaveLength(1)
  f.bridge.submissions.flush()
})

it('late receipts for a retired identity reach neither a live page nor its next catch-up', async () => {
  const f = host(false, {
    load: () => ({ submissions: [], consumedRows: [], settled: [['tab', 'old', 'a'.repeat(64)]] }),
    save: vi.fn(),
  })
  f.bridge.submissions.restore(new Set(['tab']))
  f.bridge.broadcast('session:submission', 'tab', { id: 'old', state: 'sending' })
  f.bridge.broadcast('session:submission', 'other', { id: 'old', state: 'sending' })
  await settle()
  for (const frames of [f.page, f.bridge.catchUpFrames()]) {
    expect(frames.filter(frame => frame.channel === 'session:submission').map(frame => frame.args[0])).toEqual(['other'])
  }
  f.bridge.submissions.flush()
})

it('pages get receipts of any size without the text; the host ledger keeps it whole', async () => {
  const f = host()
  const text = 'PARITY big line\n'.repeat(300_000)
  f.bridge.broadcast('session:submission', 'tab', {
    id: 'big', text, state: 'cancelled', rejected: true, warning: 'Not sent', restore: { text, attachments: [] },
  })
  await settle()
  const [shown] = f.page.filter((frame) => frame.channel === 'session:submission')
  const receipt = shown!.args[1] as Record<string, unknown>
  expect(receipt).toMatchObject({ id: 'big', state: 'cancelled', rejected: true, warning: 'Not sent' })
  expect(receipt.text).toBeUndefined()
  expect(receipt.restore).toBeUndefined()
  expect((receipt.preview as string).length).toBe(4096)
  expect(receipt.truncated).toBe(true)
  expect(JSON.stringify(shown).length).toBeLessThan(16 * 1024)
  // The whole stays with the host: a view asks for it to edit or take it back.
  expect(f.bridge.submissions.submissionDraft('tab', 'big')).toEqual({ text, attachments: [] })
  expect(f.bridge.submissions.submissionDraft('tab', 'unknown')).toBeUndefined()
  const ledger = f.bridge.catchUpFrames().filter((frame) => frame.channel === 'session:submission')
  expect(ledger.some((frame) => (frame.args[1] as { text?: string }).text === text)).toBe(true)
  // A reloaded page's catch-up carries no text either.
  f.page.length = 0
  const send = f.bridge.catchUpSink([f.view as never])
  for (const frame of f.bridge.catchUpFrames()) send(frame.channel, ...frame.args)
  await settle()
  const caught = f.page.filter((frame) => frame.channel === 'session:submission')
  expect(caught.length).toBeGreaterThan(0)
  for (const frame of caught) expect(JSON.stringify(frame).length).toBeLessThan(16 * 1024)
})

it('a reply larger than one post reaches a KaminIDE page in parts and is joined whole', async () => {
  const f = host(true)
  const text = 'draft line\n'.repeat(400_000)
  const reply = { kind: 'invoke-reply', id: 7, ok: true, result: { value: { text } } }
  expect(await f.bridge.sendTo(f.view as never, reply)).toBe(true)
  expect(f.posts.length).toBeGreaterThan(1)
  for (const post of f.posts) expect(JSON.stringify(post).length).toBeLessThan(1024 * 1024)
  const joined: unknown[] = []
  const receive = joinParts((msg) => joined.push(msg))
  for (const post of f.posts) receive(post)
  expect(joined).toEqual([reply])
})

it('a refused post is logged with its view, channel, size and reason', async () => {
  const f = host()
  ;(f.view as { postMessage: unknown }).postMessage = async () => false
  const lines: string[] = []
  const write = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => (lines.push(String(chunk)), true))
  try {
    expect(await f.bridge.sendTo(f.view as never, { kind: 'event', channel: 'some:channel', args: ['tab', 'x'.repeat(10)] })).toBe(false)
  } finally {
    write.mockRestore()
  }
  const line = lines.find((text) => text.includes('[bridge] post refused'))
  expect(line, lines.join('')).toBeDefined()
  expect(JSON.parse(line!.slice(line!.indexOf('{')))).toMatchObject({
    role: 'chat', channel: 'some:channel', kind: 'event', parts: 1, reason: 'refused at once (quota or a failed document)',
  })
})
