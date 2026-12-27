import { flushStateWrites } from '../state-writer'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { QueueEntry } from '@kamin/bridge-submissions'

// A message on its way when KaminIDE stopped is settled after the restart by
// what is known of it, never sent again: the server's list and the chat
// transcript. Known -> delivered, the input stays empty. Unknown to both -> it
// never left: the text is back in the input once and the row is gone. Server
// not reached yet -> "Unconfirmed" until it is. No state keeps the text only
// in a row the user can merely dismiss.

import { pageHostOf } from '../bridge-host.test-support'
const events = vi.hoisted(() => [] as string[])
vi.mock('vscode', () => ({}))
const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('@kaminide/host-compat', () => ({
  ipcMain: { on: vi.fn(), hasHandler: () => true,
    emit: (channel: string, _: unknown, tab: string, text: string) => events.push(channel + ':' + tab + ':' + text),
    invokeHandler: (channel: string) => { events.push(channel) }, handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn) },
}))
import { registerDraftsIPC, type NativeDrafts } from './ipc/drafts'
import { NativeSubmissions } from './native-submissions'
import { acceptSent, bindSentDrafts } from './sent-draft'
import type { HostFrame } from '@kamin/bridge-contracts/workspace-protocol'

const cfg = { serverUrl: 'ws://synthetic.invalid', token: 'synthetic-not-a-credential' }
const TAB = 'chat-a'
let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'restored-unsent-'))
  handlers.clear()
  events.length = 0
})
afterEach(async () => { await flushStateWrites(); fs.rmSync(dir, { recursive: true, force: true }) })

/** One KaminIDE start over the same disk. Every frame goes to the drafts and
 *  the ledger as the host's broadcast sends it (bridge-host.ts). */
function start(disk: readonly QueueEntry[] = []) {
  const attached: string[] = []
  const views: Array<Record<string, unknown>> = []
  let submissions!: NativeSubmissions
  let drafts!: NativeDrafts
  const deliver = (channel: string, ...args: unknown[]) => {
    const frame = { kind: 'event', channel, args } as HostFrame
    if (submissions.observe(frame, drafts) === false) return
    if (channel === 'session:submission' && (args[1] as { id?: string })?.id) views.push(args[1] as Record<string, unknown>)
  }
  drafts = registerDraftsIPC({ storageDir: () => dir, config: () => cfg, published: vi.fn(), tabIds: () => [TAB] })
  submissions = new NativeSubmissions({
    storageDir: () => dir,
    config: () => cfg,
    publish: deliver,
    entries: () => [],
    chat: (tabId) => drafts.chat(tabId),
    transcriptOnDisk: async () => disk,
    attach: (tabId) => attached.push(tabId),
  })
  bindSentDrafts(submissions, drafts)
  return { drafts, submissions, deliver, views, attached }
}
type Run = ReturnType<typeof start>
const draft = async () => (await handlers.get('workspace:draft:get')!({}, TAB) as { value: { text: string } }).value.text
async function type(text: string) {
  const { revision } = handlers.get('workspace:draft:get')!({}, TAB) as { revision: number }
  expect(await handlers.get('workspace:draft:update')!({}, TAB, revision, { text, attachments: [] })).toMatchObject({ accepted: true })
}
const rows = (run: Run, id: string) =>
  run.submissions.snapshot().map((frame) => (frame.args as unknown[])[1] as { id?: string; state?: string; committed?: boolean })
    .filter((receipt) => receipt.id === id)
/** The chat comes back and its transcript on disk is read. */
async function bind(run: Run) {
  run.drafts.bound(TAB)
  for (let i = 0; i < 4; i++) await Promise.resolve()
}
const attach = (run: Run, known: string[]) => run.deliver('session:submission', TAB, { id: '', known })

it('a stop between the ledger write and the send: after the restart the text is in the input once, no row', async () => {
  const first = start()
  await type('never left the host')
  expect(await acceptSent(first.submissions, first.drafts, 'pty-submit-text', [TAB, 'never left the host', 'm1'])).toBe(true)
  expect(await draft()).toBe('')

  const second = start()
  await bind(second)
  // Before the server answers the row stays, unconfirmed, and nothing is sent;
  // the chat, dormant since the restart, is attached to get the server's list.
  expect(rows(second, 'm1')).toMatchObject([{ state: 'uncertain' }])
  expect(second.attached).toEqual([TAB])
  expect(await draft()).toBe('')
  attach(second, [])
  expect(await draft()).toBe('never left the host')
  expect(rows(second, 'm1')).toEqual([])
  expect(second.views.at(-1)).toMatchObject({ id: 'm1', state: 'cancelled', rejected: true })

  // Once: a later attach, and another restart, give nothing back again.
  attach(second, [])
  await second.submissions.flush()
  const third = start()
  await bind(third)
  attach(third, [])
  expect(await draft()).toBe('never left the host')
  expect(rows(third, 'm1')).toEqual([])
  // Its id stays a duplicate barrier: a replayed frame does not send it.
  expect(await third.submissions.accept({ kind: 'send', channel: 'pty-submit-text', args: [TAB, 'never left the host', 'm1'] })).toBe(false)
})

it('a stop before the draft was cleared as well: the input holds the text once, not twice', async () => {
  const first = start()
  await type('written, not cleared')
  const stopped = { sentFrom: first.drafts.sentFrom, clearSent: () => {} }
  expect(await acceptSent(first.submissions, stopped, 'pty-submit-text', [TAB, 'written, not cleared', 'm2'])).toBe(true)
  expect(await draft()).toBe('written, not cleared')

  const second = start()
  attach(second, []) // the server may answer before the chat is bound
  await bind(second)
  expect(await draft()).toBe('written, not cleared')
  expect(rows(second, 'm2')).toEqual([])
})

it('a stop after the server accepted it: delivered, the input stays empty', async () => {
  const first = start()
  await type('the server has this')
  expect(await acceptSent(first.submissions, first.drafts, 'pty-submit-text', [TAB, 'the server has this', 'm3'])).toBe(true)

  const second = start()
  await bind(second)
  expect(second.attached).toEqual([TAB])
  attach(second, ['m3'])
  // The server's receipt for that id settles the row; nothing comes back.
  second.deliver('session:submission', TAB, { id: 'm3', state: 'read', uuid: 'u-3', cancelable: false })
  second.deliver('jsonl-entries', TAB, [{ type: 'user', uuid: 'u-3', message: { content: 'the server has this' } }])
  expect(await draft()).toBe('')
  expect(rows(second, 'm3')).toMatchObject([{ committed: true }])
  expect(second.views.some((receipt) => receipt.rejected)).toBe(false)
})

it('a delivered message the server no longer tracks is settled by the transcript, not given back', async () => {
  const first = start()
  await type('the transcript has this')
  const sentAt = Date.now()
  expect(await acceptSent(first.submissions, first.drafts, 'pty-submit-text', [TAB, 'the transcript has this', 'm4'])).toBe(true)

  const second = start([{ type: 'user', uuid: 'row-4', timestamp: new Date(sentAt + 1000).toISOString(),
    message: { content: 'the transcript has this' } }])
  await bind(second)
  attach(second, [])
  expect(await draft()).toBe('')
  expect(rows(second, 'm4')).toMatchObject([{ committed: true }])
})

it('a message older than the part of the transcript read from disk stays unconfirmed, not given back', async () => {
  const first = start()
  await type('sent long ago')
  expect(await acceptSent(first.submissions, first.drafts, 'pty-submit-text', [TAB, 'sent long ago', 'm6'])).toBe(true)

  // The disk tail starts after it was sent: its absence there proves nothing.
  const later = new Date(Date.now() + 60_000).toISOString()
  const second = start([{ type: 'user', uuid: 'row-later', timestamp: later, message: { content: 'something newer' } }])
  await bind(second)
  attach(second, [])
  expect(await draft()).toBe('')
  expect(rows(second, 'm6')).toMatchObject([{ state: 'uncertain' }])
})

it('an unsent message composed with attachments comes back with them', async () => {
  const first = start()
  const attachments = [{ path: 'C:/synthetic/shot.png', name: 'shot.png', ext: 'png', dataUri: 'data:image/png;base64,AAAA' }]
  const { revision } = handlers.get('workspace:draft:get')!({}, TAB) as { revision: number }
  await handlers.get('workspace:draft:update')!({}, TAB, revision, { text: 'look', attachments })
  const message = 'look\nC:/synthetic/shot.png'
  expect(await acceptSent(first.submissions, first.drafts, 'pty-submit-text', [TAB, message, 'm5', { text: 'look', attachments }])).toBe(true)

  const second = start()
  await bind(second)
  attach(second, [])
  const state = await handlers.get('workspace:draft:get')!({}, TAB) as { value: { text: string; attachments: Array<{ path: string }> } }
  expect(state.value.text).toBe('look')
  expect(state.value.attachments.map((a) => a.path)).toEqual(['C:/synthetic/shot.png'])
})

async function heldSend(fail = false) {
  const run = start()
  const host = pageHostOf({ tabs: { getConnection: () => ({}) } })
  host.file({ submissions: run.submissions, drafts: run.drafts })
  const a = host.attach(), b = host.attach()
  const open = fs.promises.open
  let enter!: () => void, release!: () => void
  const entered = new Promise<void>(r => { enter = r })
  const held = new Promise<void>(r => { release = r })
  const spy = vi.spyOn(fs.promises, 'open').mockImplementationOnce(async (...args) => {
    const handle = await open(...args)
    const sync = handle.sync.bind(handle)
    handle.sync = async () => {
      enter()
      await held
      if (fail) throw new Error('disk full')
      await sync()
    }
    return handle
  })
  const first = a.say({ kind: 'send', channel: 'pty-submit-text', args: [TAB, 'first', 'm1'] })
  await entered
  spy.mockRestore()
  return { ...host, b, first, release }
}

it.each([false, true])('orders both pages behind the send until fsync settles, failure=%s', async fail => {
  const { b, first, release } = await heldSend(fail)
  const send = (channel: string, tab: string, text: string) => b.say({ kind: 'send', channel, args: [tab, text, 'm2'] })
  const invoke = (channel: string, id: number) => b.say({ kind: 'invoke', channel, args: [TAB], id, generation: 'doc' })
  const tail = [send('session:escape', TAB, ''), send('pty-input', TAB, 'command'), invoke('get-tab-model', 1),
    send('pty-submit-text', TAB, 'second'), send('change-model', TAB, 'model')]
  await send('pty-input', 'other', 'live')
  await invoke('get-config', 2)
  const during = [...events]
  release()
  await Promise.all([first, ...tail])
  expect(during).toEqual(['pty-input:other:live', 'get-config'])
  expect(events.slice(2)).toEqual([...(fail ? [] : ['pty-submit-text:chat-a:first']), 'session:escape:chat-a:',
    'pty-input:chat-a:command', 'get-tab-model', 'pty-submit-text:chat-a:second', 'change-model:chat-a:model'])
})

it('returns an accepted send to the composer after disposal during fsync', async () => {
  const { host, first, release } = await heldSend()
  host.dispose()
  release()
  await first
  await flushStateWrites()
  expect(events).toEqual([])
  const next = start()
  await bind(next)
  attach(next, [])
  expect(await draft()).toBe('first')
  expect(rows(next, 'm1')).toEqual([])
  await next.submissions.flush()
})

it('dispatches consecutive sends in order', async () => {
  const { b, first, release } = await heldSend()
  const second = b.say({ kind: 'send', channel: 'pty-submit-text', args: [TAB, 'second', 'm2'] })
  release()
  await Promise.all([first, second])
  expect(events).toEqual(['pty-submit-text:chat-a:first', 'pty-submit-text:chat-a:second'])
})
