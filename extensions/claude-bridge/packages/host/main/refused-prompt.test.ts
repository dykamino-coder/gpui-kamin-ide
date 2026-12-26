import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { QueueEntry } from '@kamin/bridge-submissions'
import { blockedPrompt } from '@kamin/bridge-submissions/fixtures'
import type { HostFrame } from '@kamin/bridge-contracts/workspace-protocol'

// A hook refused a message while the server that would have said so was gone
// (its restart, a lost connection): the transcript still has the record, and
// the message comes back from it with its attachments (INC-2026-0243).

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('@kaminide/host-compat', () => ({
  ipcMain: { on: vi.fn(), handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn) },
}))
import { registerDraftsIPC, type NativeDrafts } from './ipc/drafts'
import { NativeSubmissions } from './native-submissions'
import { acceptSent, bindSentDrafts } from './sent-draft'

const cfg = { serverUrl: 'ws://synthetic.invalid', token: 'synthetic-not-a-credential' }
const TAB = 'chat-a'
const REFUSED = 'Not sent: a hook blocked it. Refused by the test hook'
const FILE = 'C:/synthetic/shot.png'
const attachments = [{ path: FILE, name: 'shot.png', ext: 'png' }]
const MESSAGE = `look\n${FILE}`
let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'refused-prompt-'))
  handlers.clear()
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

function start(disk: readonly QueueEntry[] = []) {
  const views: Array<Record<string, unknown>> = []
  let entries: readonly QueueEntry[] = []
  let submissions!: NativeSubmissions
  let drafts!: NativeDrafts
  const deliver = (channel: string, ...args: unknown[]) => {
    const frame = { kind: 'event', channel, args } as HostFrame
    if (channel === 'jsonl-entries') entries = entries.concat(args[1] as QueueEntry[])
    drafts.observe(frame)
    submissions.observe(frame)
    if (channel === 'session:submission' && (args[1] as { id?: string })?.id) views.push(args[1] as Record<string, unknown>)
  }
  drafts = registerDraftsIPC({ storageDir: () => dir, config: () => cfg, published: vi.fn(), tabIds: () => [TAB] })
  submissions = new NativeSubmissions({
    storageDir: () => dir, config: () => cfg, publish: deliver, entries: () => entries,
    chat: (tabId) => drafts.chat(tabId), transcriptOnDisk: async () => disk, attach: vi.fn(),
  })
  bindSentDrafts(submissions, drafts)
  return { drafts, submissions, deliver, views }
}
type Run = ReturnType<typeof start>
type Draft = { text: string; attachments: Array<{ path: string }> }

const draft = () => (handlers.get('workspace:draft:get')!({}, TAB) as { value: Draft }).value
function send(run: Run, id: string) {
  const { revision } = handlers.get('workspace:draft:get')!({}, TAB) as { revision: number }
  handlers.get('workspace:draft:update')!({}, TAB, revision, { text: 'look', attachments })
  expect(acceptSent(run.submissions, run.drafts, 'pty-submit-text', [TAB, MESSAGE, id, { text: 'look', attachments }])).toBe(true)
  expect(draft().text).toBe('')
}
const listed = (run: Run, known: string[]) => run.deliver('session:submission', TAB, { id: '', known })
const last = (run: Run, id: string) => run.views.filter((receipt) => receipt.id === id).at(-1)
function returned(run: Run, id: string) {
  expect(draft()).toMatchObject({ text: 'look', attachments: [{ path: FILE }] })
  expect(run.views.filter((receipt) => receipt.rejected)).toEqual([
    expect.objectContaining({ id, state: 'cancelled', warning: REFUSED }),
  ])
}

it('comes back after a restart of the program, with its reason and once', async () => {
  send(start(), 'm1')
  const record = blockedPrompt(MESSAGE, 'r1', Date.now())
  const second = start([record])
  second.drafts.bound(TAB)
  for (let i = 0; i < 4; i++) await Promise.resolve()
  listed(second, [])
  returned(second, 'm1')
  second.deliver('jsonl-entries', TAB, [record])
  returned(second, 'm1')
})

it.each(['before', 'after'])('comes back when the record arrives %s the list of a restarted server', (order) => {
  const run = start()
  send(run, 'm1')
  run.deliver('session:submission', TAB, { id: 'm1', state: 'sending' })
  const record = [blockedPrompt(MESSAGE, 'r1', Date.now())]
  if (order === 'before') run.deliver('jsonl-entries', TAB, record)
  listed(run, [])
  if (order === 'after') run.deliver('jsonl-entries', TAB, record)
  returned(run, 'm1')
})

it('sent again, waits for an answer of its own', () => {
  const run = start()
  send(run, 'm1')
  const record = blockedPrompt(MESSAGE, 'r1', Date.now())
  listed(run, [])
  run.deliver('jsonl-entries', TAB, [record])
  returned(run, 'm1')
  send(run, 'm2')
  // Its server is gone as well: only a row stored for it settles it.
  run.deliver('session:submission', TAB, { id: 'm2', state: 'uncertain' })
  run.deliver('jsonl-entries', TAB, [record])
  expect(draft().text).toBe('')
  expect(last(run, 'm2')).toMatchObject({ state: 'uncertain' })
  const row = { type: 'user', uuid: 'u2', timestamp: new Date().toISOString(), message: { content: MESSAGE } }
  run.deliver('jsonl-entries', TAB, [row])
  expect(last(run, 'm2')).toMatchObject({ committed: true })
})
