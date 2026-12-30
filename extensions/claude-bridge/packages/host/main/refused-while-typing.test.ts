import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WorkspaceDraftClient } from '@kamin/bridge-client/composer'
import type { HostFrame } from '@kamin/bridge-contracts/workspace-protocol'
import type { WorkspaceDraft, WorkspaceDraftState, WorkspaceDraftWireReply, WorkspaceDraftWireState } from '@kamin/bridge-contracts/workspace-draft'
import { flushStateWrites } from '../state-writer'

// A message comes back while the page holds text the host has not seen. Which of the two goes on was
// the person's to choose, and until then the new text was in the page alone, under the id of a tab:
// the program started again without it (INC-2026-0383).

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('@kaminide/host-compat', () => ({
  ipcMain: { on: vi.fn(), handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn) },
}))
import { registerDraftsIPC } from './ipc/drafts'
import { NativeSubmissions } from './native-submissions'
import { acceptSent, bindSentDrafts } from './sent-draft'

const file = (path: string) => ({ path, name: path, ext: 'txt' })
const SENT = { text: 'sent', attachments: [file('a')] }, TYPED = { text: 'typed after', attachments: [file('b')] }
let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'refused-while-typing-')); handlers.clear() })
afterEach(async () => { await flushStateWrites(); fs.rmSync(dir, { recursive: true, force: true }) })
const settle = () => new Promise(resolve => setTimeout(resolve, 60))
const soon = (check: () => void) => vi.waitFor(check, { timeout: 5000 })

/** The program over `dir`: its tabs have new ids at every start, the chat stays. */
async function start(tab: string) {
  const config = () => ({ serverUrl: 'ws://synthetic.invalid', token: 'synthetic-not-a-credential' })
  const cards = new Map<string, WorkspaceDraft>()
  const rows = new Map<string, Record<string, unknown>>()
  const call = async <T>(channel: string, ...args: unknown[]) => structuredClone(await handlers.get(channel)!({}, ...args)) as T
  let input: WorkspaceDraft = { text: '', attachments: [] }
  let onPublished = () => {}
  const deliver = (channel: string, ...args: unknown[]) => {
    if (submissions.observe({ kind: 'event', channel, args } as HostFrame, drafts) === false) return
    const row = args[1] as { id?: string } | undefined
    if (channel === 'session:submission' && row?.id) rows.set(row.id, { ...rows.get(row.id), ...row })
  }
  const drafts = registerDraftsIPC({
    storageDir: () => dir, config, tabIds: () => [tab],
    published: (id, state) => { onPublished(); const told = structuredClone(state) as WorkspaceDraftWireState; queueMicrotask(() => client.observe(id, told)) },
    savedRestore: (id, message) => submissions.keptDraft(id, message), waitingRestores: id => submissions.keptIds(id),
    claimRestore: (_tab, id) => { const card = cards.get(id); cards.delete(id); return card && { draft: card, unrestored: [] } },
    keepRestore: (_tab, id, card) => void cards.set(id, card),
    keptNotice: (id, update) => deliver('session:submission', id, update),
  })
  const submissions: NativeSubmissions = new NativeSubmissions({
    storageDir: () => dir, config, publish: deliver, entries: () => [], chat: id => drafts.chat(id), returned: drafts.returned,
  })
  drafts.useChats({ key: () => 'the-chat', live: () => ['the-chat'] })
  bindSentDrafts(submissions, drafts)
  drafts.bound(tab)
  for (const frame of submissions.snapshot()) {
    const row = (frame.args as unknown[] | undefined)?.[1] as { id?: string } | undefined
    if (frame.channel === 'session:submission' && row?.id) rows.set(row.id, row)
  }
  const client = new WorkspaceDraftClient({
    get: id => call<WorkspaceDraftState>('workspace:draft:get', id),
    update: (id, ...args) => call<WorkspaceDraftWireReply>('workspace:draft:update', id, ...args),
  })
  client.watch(tab, value => { input = value })
  await settle()
  return { client, drafts, deliver, rows, input: () => input, tab,
    async send() {
      client.save(tab, SENT)
      await settle()
      expect(await acceptSent(submissions, drafts, 'pty-submit-text', [tab, SENT.text, 'm1', SENT])).toBe(true)
      await settle()
    },
    /** B is typed as the host writes A: before the write, or before the page hears of it. */
    type(order: string) {
      if (order === 'before') return client.save(tab, TYPED)
      onPublished = () => { onPublished = () => {}; client.save(tab, TYPED) }
    },
    resolve: (action: string) => call('submission:resolve-kept', tab, 'm1', action),
  }
}
const card = { rejected: true, kept: { preview: 'sent', files: 1 }, warning: 'Blocked by a hook.' }
const refusal = { id: 'm1', state: 'cancelled', rejected: true, text: SENT.text, restore: SENT, warning: 'Blocked by a hook' }

const orders = ['before', 'after']
it.each(orders)('a refused message and the text typed %s its return are both there after the program starts again', async order => {
  const run = await start('tab-1')
  await run.send()
  run.type(order)
  run.deliver('session:submission', run.tab, refusal)
  await soon(() => {
    expect(run.rows.get('m1')).toMatchObject(card)
    expect(run.client.status(run.tab)).toBe('saved')
  })
  await flushStateWrites()

  const again = await start('tab-2')
  expect(again.input()).toEqual(TYPED)
  expect(again.rows.get('m1')).toMatchObject(card)
  expect(await again.resolve('restore')).toBe('done')
  await soon(() => expect(again.input()).toEqual({ text: 'sent\ntyped after', attachments: [file('a'), file('b')] }))
})

it.each(orders.flatMap(order => [[order, 'program'], [order, 'server']]))(
  'a message the person took back is in front of the text typed %s its return, also after a start (held by the %s)', async (order, holder) => {
  const run = await start('tab-1')
  await run.send()
  run.type(order)
  if (holder === 'server') run.deliver('session:submission', run.tab, { ...refusal, takenBack: true })
  else expect(await run.drafts.returnQueue(run.tab, [SENT], ['m1'])).toBe(true)
  const both = { text: 'sent\ntyped after', attachments: [file('a'), file('b')] }
  await soon(() => {
    expect(run.input()).toEqual(both)
    expect(run.client.status(run.tab)).toBe('saved')
  })
  await flushStateWrites()
  expect((await start('tab-2')).input()).toEqual(both)
})

it('a message the host could not deliver never joins the text the page still holds', async () => {
  const run = await start('tab-1')
  await run.send()
  run.type('after')
  expect(await run.drafts.returnQueue(run.tab, [SENT], ['m1'], false)).toBe(true)
  await soon(() => expect(run.rows.get('m1')).toMatchObject({ kept: { preview: 'sent' } }))
  expect(run.input()).toEqual(TYPED)
})