import { call, config, dir } from './draft-channels.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it, vi } from 'vitest'

// A draft typed in the KaminIDE chat panel lived only in the panel's document
// state: closing the panel lost it. The host keeps it, as the browser
// workspace host does, so a panel opened again (or another view) gets it back.

import { holdNextSync } from '../../held-file.test-support'
import { registerDraftsIPC } from './drafts'
import { acceptSent } from '../sent-draft'

function register(broadcast = vi.fn(), tabIds = ['tab-1']) {
  const drafts = registerDraftsIPC({ storageDir: () => dir, config: () => config, published: broadcast, tabIds: () => tabIds })
  return { broadcast, drafts }
}

it.each([true, false])('late text-only save compares the real attachment list (sent: %s)', async attached => {
  const { drafts } = register()
  const file = { path: '/workspace/file', name: 'file', ext: '' }
  await call('workspace:draft:update', 'tab-1', 0, { text: 'before', attachments: [file] })
  drafts.expectSent('tab-1', { text: 'sent', attachments: attached ? [file] : [] })
  expect(await call('workspace:draft:update', 'tab-1', 0, { text: 'stale' })).toMatchObject({ accepted: false })
  await call('workspace:draft:update', 'tab-1', 1, { text: 'sent' })
  register()
  expect(call('workspace:draft:get', 'tab-1')).toMatchObject(attached
    ? { revision: 3, value: { text: '', attachments: [] } }
    : { revision: 2, value: { text: 'sent', attachments: [file] } })
})

it('a draft typed in a panel is there for the next panel, and after the host restarts', async () => {
  const { broadcast } = register()
  const empty = call('workspace:draft:get', 'tab-1') as { revision: number }
  const reply = await call('workspace:draft:update', 'tab-1', empty.revision, { text: 'half a thought', attachments: [] }) as {
    accepted: boolean
    state: unknown
  }
  expect(reply.accepted).toBe(true)
  expect(broadcast).toHaveBeenCalledWith('tab-1', reply.state)
  // The panel is closed and opened again: a new document asks the host.
  expect(call('workspace:draft:get', 'tab-1')).toMatchObject({ value: { text: 'half a thought' } })
  // The extension host restarts with the same storage.
  register()
  expect(call('workspace:draft:get', 'tab-1')).toMatchObject({ value: { text: 'half a thought' } })
})

it("a refused message goes back into its chat's draft on the host, with no panel open", async () => {
  // The panel's composer stays out of it once drafts live on the host (as the
  // browser page does): the host is the one that returns a refused message,
  // as the browser workspace host does. Before, nobody did.
  const broadcast = vi.fn()
  const kept = new Map([['m1', { text: 'please run the tests', attachments: [] }]])
  const drafts = registerDraftsIPC({
    storageDir: () => dir,
    config: () => config,
    published: broadcast,
    tabIds: () => ['tab-1'],
    claimRestore: (tabId, id) => {
      const draft = tabId === 'tab-1' ? kept.get(id) : undefined
      return draft && { draft, unrestored: [] }
    },
  })
  drafts.useChats({ key: (id) => `chat-of-${id}`, live: () => ['chat-of-tab-1'] })
  await call('workspace:draft:update', 'tab-1', 0, { text: 'typed meanwhile', attachments: [] })
  const refusal = { kind: 'event', channel: 'session:submission', args: ['tab-1', { id: 'm1', rejected: true, state: 'cancelled' }] }
  await drafts.observe(refusal)
  await drafts.observe(refusal) // a repeated frame changes nothing
  const state = call('workspace:draft:get', 'tab-1') as { value: { text: string } }
  expect(state.value.text).toContain('please run the tests')
  expect(state.value.text).toContain('typed meanwhile')
  expect(state.value.text.split('please run the tests')).toHaveLength(2)
  expect(broadcast).toHaveBeenLastCalledWith('tab-1', expect.objectContaining({ value: state.value }))
  // A restarted host still has it.
  register(vi.fn(), ['tab-1']).drafts.useChats({ key: (id) => `chat-of-${id}`, live: () => ['chat-of-tab-1'] })
  expect((call('workspace:draft:get', 'tab-1') as { value: { text: string } }).value.text).toContain('please run the tests')
})

it('a host that keeps refusals returns one once per chat and never into newer typing', async () => {
  const sent = { text: 'please run the tests', attachments: [{ path: '/workspace/log.txt', name: 'log.txt', ext: 'txt' }] }
  const held = new Map([['m1', sent], ['m2', { text: 'second message', attachments: [] }]])
  const kept = new Map<string, unknown>()
  const notices: Array<Record<string, unknown>> = []
  const drafts = registerDraftsIPC({
    storageDir: () => dir,
    config: () => config,
    published: vi.fn(),
    tabIds: () => ['tab-1', 'tab-2'],
    claimRestore: (_tabId, id) => {
      const draft = held.get(id)
      held.delete(id)
      return draft && { draft, unrestored: [] }
    },
    keepRestore: (_tabId, id, draft) => void kept.set(id, draft),
    keptNotice: (_tabId, update) => void notices.push(update),
  })
  // Both tabs show one chat: one draft.
  drafts.useChats({ key: () => 'chat-1', live: () => ['chat-1'] })
  const refusal = (tabId: string, id: string) =>
    drafts.observe({ kind: 'event', channel: 'session:submission', args: [tabId, { id, text: 'wire text', rejected: true, state: 'cancelled' }] })
  const draft = () => (call('workspace:draft:get', 'tab-2') as { revision: number; value: unknown })
  await refusal('tab-1', 'm1')
  await refusal('tab-2', 'm1')
  expect(draft().value).toEqual(sent)
  // The user writes on; a refusal that arrives now leaves that text alone.
  await call('workspace:draft:update', 'tab-2', draft().revision, { text: 'newer text', attachments: [] })
  await refusal('tab-1', 'm2')
  expect(draft().value).toEqual({ text: 'newer text', attachments: [] })
  expect([...kept]).toEqual([['m2', { text: 'second message', attachments: [] }]])
  expect(notices).toEqual([expect.objectContaining({ id: 'm2', rejected: true, kept: { bytes: 14, preview: 'second message', files: 0 } })])
})

it('a refusal goes in front of the text the input held when the message was sent', async () => {
  const held = new Map([['m1', { text: 'fresh', attachments: [] }]])
  const drafts = registerDraftsIPC({
    storageDir: () => dir,
    config: () => config,
    published: vi.fn(),
    tabIds: () => ['tab-1'],
    claimRestore: (_tabId, id) => {
      const draft = held.get(id)
      held.delete(id)
      return draft && { draft, unrestored: [] }
    },
    keepRestore: vi.fn(),
    keptNotice: vi.fn(),
  })
  const seed = { text: 'second chat', attachments: [] }
  const draft = () => call('workspace:draft:get', 'tab-1') as { revision: number; value: unknown }
  await call('workspace:draft:update', 'tab-1', draft().revision, seed)
  // Sent from other text than the input holds: the input keeps its text.
  const submissions = { accept: () => true, submissionDraft: () => undefined }
  expect(await acceptSent(submissions, drafts, 'pty-submit-text', ['tab-1', 'fresh', 'm1', { text: 'fresh', attachments: [] }])).toBe(true)
  expect(draft().value).toEqual(seed)
  const refusal = { kind: 'event' as const, channel: 'session:submission', args: ['tab-1', { id: 'm1', text: 'fresh', rejected: true, state: 'cancelled' }] }
  await drafts.observe(refusal)
  await drafts.observe(refusal)
  expect(draft().value).toEqual({ text: 'fresh\nsecond chat', attachments: [] })
})

it('a stale revision is refused, and a closed chat takes its draft with it', async () => {
  const ids = ['tab-1', 'tab-2']
  const { drafts } = register(vi.fn(), ids)
  await call('workspace:draft:update', 'tab-1', 0, { text: 'one', attachments: [] })
  await call('workspace:draft:update', 'tab-2', 0, { text: 'two', attachments: [] })
  expect(await call('workspace:draft:update', 'tab-1', 0, { text: 'other view', attachments: [] })).toMatchObject({
    accepted: false,
  })
  ids.splice(1, 1)
  await drafts.prune()
  expect(call('workspace:draft:get', 'tab-2')).toMatchObject({ revision: 0, value: { text: '' } })
  expect(call('workspace:draft:get', 'tab-1')).toMatchObject({ value: { text: 'one' } })
})

it('a store that cannot be read does not stop a message', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  fs.writeFileSync(path.join(dir, 'workspace-drafts.json'), '{')
  const { drafts } = register()
  const accept = vi.fn(() => true)
  const submissions = { accept, submissionDraft: () => undefined }
  expect(await acceptSent(submissions, drafts, 'pty-submit-text', ['tab-1', 'hello', 'id-1'])).toBe(true)
  expect(accept).toHaveBeenCalledOnce()
  expect(warn).toHaveBeenCalled()
  warn.mockRestore()
})

it.each([true, false])('reserves a revision through sync without blocking a different chat (fail %s)', async fail => {
  const { broadcast } = register(vi.fn(), ['tab-1', 'tab-2'])
  const edit = (tab: string, text: string) => call('workspace:draft:update', tab, 1, { text })
  for (const id of ['tab-1', 'tab-2']) await call('workspace:draft:update', id, 0, { text: 'seed', attachments: [] })
  broadcast.mockClear()
  const disk = holdNextSync(fail)
  const first = edit('tab-1', 'first')
  await disk.waiting
  const other = edit('tab-1', 'other')
  try {
    expect(await edit('tab-2', 'free')).toMatchObject({ accepted: true })
    expect(broadcast.mock.calls.map(([id]) => id)).toEqual(['tab-2'])
  } finally { disk.release(); disk.restore() }
  if (fail) await expect(first).rejects.toThrow('disk full')
  else expect(await first).toMatchObject({ accepted: true })
  expect(await other).toMatchObject({ accepted: fail })
  register()
  expect(call('workspace:draft:get', 'tab-1')).toMatchObject({ revision: 2, value: { text: fail ? 'other' : 'first' } })
})

it('delivers after the journal while a read and stale edit wait for the draft clear', async () => {
  const { drafts } = register()
  await call('workspace:draft:update', 'tab-1', 0, { text: 'once', attachments: [] })
  const disk = holdNextSync()
  const deliver = vi.fn()
  const sent = Promise.resolve(acceptSent({ accept: async () => true, submissionDraft: () => undefined },
    drafts, 'pty-submit-text', ['tab-1', 'once', 'm1'])).then(ok => { if (ok) deliver() })
  await disk.waiting
  const read = call('workspace:draft:get', 'tab-1')
  const edit = call('workspace:draft:update', 'tab-1', 1, { text: 'old' })
  const delivered = deliver.mock.calls.length
  disk.release()
  disk.restore()
  await sent
  expect(await read).toMatchObject({ revision: 2, value: { text: '' } })
  expect(await edit).toMatchObject({ accepted: false })
  expect(delivered).toBe(1)
})

it('tells the pages the draft of the chat that comes on the screen before the switch itself', async () => {
  const { broadcast, drafts } = register(vi.fn(), ['tab-1', 'tab-2'])
  const shown = (tab: string | null) => { broadcast.mockClear(); drafts.observe({ kind: 'event', channel: 'tab:switched', args: [tab, 1, 1] }); return broadcast.mock.calls }
  expect(shown('tab-1')).toEqual([])
  expect(shown(null)).toEqual([])
  await call('workspace:draft:update', 'tab-1', 0, { text: 'four\nlines\nof\ntext', attachments: [] })
  expect(shown('tab-1')).toEqual([['tab-1', call('workspace:draft:get', 'tab-1')]])
  expect(shown('tab-2')).toEqual([])
  const file = { path: '/workspace/file', name: 'file', ext: '' }
  await call('workspace:draft:update', 'tab-1', 1, { text: 'with a file', attachments: [file] })
  expect(shown('tab-1')).toEqual([['tab-1', call('workspace:draft:get', 'tab-1')]])
  // A picture that is no reference stays with the host: a page that lacks it asks.
  await call('workspace:draft:update', 'tab-1', 2, { text: 'with a picture', attachments: [{ ...file, dataUri: 'data:image/png;base64,AAAA' }] })
  expect(shown('tab-1')).toEqual([['tab-1', { revision: 3, manifest: expect.any(String), value: { text: 'with a picture' } }]])
  // The rows of a chat can come long before it is chosen.
  broadcast.mockClear()
  drafts.ahead('tab-1')
  expect(broadcast.mock.calls).toEqual([['tab-1', expect.objectContaining({ revision: 3 })]])
})
