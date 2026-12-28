import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { QueueEntry } from '@kamin/bridge-submissions'
import { blockedPrompt } from '@kamin/bridge-submissions/fixtures'
import type { HostFrame } from '@kamin/bridge-contracts/workspace-protocol'
import type { WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'
import { WorkspacePresentation } from '../presentation'
import { SubmissionJournal } from '../submission-journal'
import { flushStateWrites } from '../state-writer'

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
afterEach(async () => {
  vi.restoreAllMocks()
  await flushStateWrites()
  fs.rmSync(dir, { recursive: true, force: true })
})

function start(disk: readonly QueueEntry[] = []) {
  const views: Array<Record<string, unknown>> = []
  // What the tab's connection holds of a card: gone with the process.
  const cards = new Map<string, WorkspaceDraft>()
  let entries: readonly QueueEntry[] = []
  let submissions!: NativeSubmissions
  let drafts!: NativeDrafts
  const deliver = (channel: string, ...args: unknown[]) => {
    const frame = { kind: 'event', channel, args } as HostFrame
    if (channel === 'jsonl-entries') entries = entries.concat(args[1] as QueueEntry[])
    if (submissions.observe(frame, drafts) === false) return
    if (channel === 'session:submission' && (args[1] as { id?: string })?.id) views.push(args[1] as Record<string, unknown>)
  }
  drafts = registerDraftsIPC({
    storageDir: () => dir, config: () => cfg, published: vi.fn(), tabIds: () => [TAB],
    savedRestore: (tabId, id) => submissions.keptDraft(tabId, id),
    waitingRestores: (tabId) => submissions.keptIds(tabId),
    claimRestore: (_tabId, id) => {
      const card = cards.get(id)
      cards.delete(id)
      return card && { draft: card, unrestored: [] }
    },
    keepRestore: (_tabId, id, card) => void cards.set(id, card),
    keptNotice: (tabId, update) => deliver('session:submission', tabId, update),
  })
  submissions = new NativeSubmissions({
    storageDir: () => dir, config: () => cfg, publish: deliver, entries: () => entries,
    chat: (tabId) => drafts.chat(tabId), returned: drafts.returned, transcriptOnDisk: async () => disk, attach: vi.fn(),
  })
  bindSentDrafts(submissions, drafts)
  return { drafts, submissions, deliver, views }
}
type Run = ReturnType<typeof start>
type Draft = { text: string; attachments: Array<{ path: string }> }

const draft = async () => (await handlers.get('workspace:draft:get')!({}, TAB) as { value: Draft }).value
async function type(text: string, files: typeof attachments = []) {
  const { revision } = await handlers.get('workspace:draft:get')!({}, TAB) as { revision: number }
  await handlers.get('workspace:draft:update')!({}, TAB, revision, { text, attachments: files })
}
async function send(run: Run, id: string) {
  await type('look', attachments)
  expect(await acceptSent(run.submissions, run.drafts, 'pty-submit-text', [TAB, MESSAGE, id, { text: 'look', attachments }])).toBe(true)
  expect((await draft()).text).toBe('')
}
/** The program starts again over the same disk; the restarted server has nothing. */
async function restart(disk: readonly QueueEntry[]) {
  const run = start(disk)
  run.drafts.bound(TAB)
  for (let i = 0; i < 4; i++) await Promise.resolve()
  listed(run, [])
  await run.drafts.busy?.(TAB)
  return run
}
/** The journal on disk, as the next start reads it. */
const journal = () => JSON.parse(fs.readFileSync(path.join(dir, 'workspace-submissions-v2.json'), 'utf8')) as {
  submissions: Array<{ receipt: { id: string; kept?: unknown } }>
}
const filed = () => journal().submissions.map(({ receipt }) => receipt.id)
/** The next writes of the journal do not end, or fail, until `release`. */
function holdWrites(fail: boolean) {
  const open = fs.promises.open
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  const spy = vi.spyOn(fs.promises, 'open').mockImplementation(async (...args) => {
    if (!String(args[0]).includes('workspace-submissions')) return open(...args)
    await held
    if (fail) throw new Error('disk full')
    return open(...args)
  })
  return { spy, release }
}
const listed = (run: Run, known: string[]) => run.deliver('session:submission', TAB, { id: '', known })
const last = (run: Run, id: string) => run.views.filter((receipt) => receipt.id === id).at(-1)
async function returned(run: Run, id: string) {
  expect(await draft()).toMatchObject({ text: 'look', attachments: [{ path: FILE }] })
  expect(run.views.filter((receipt) => receipt.rejected)).toEqual([
    expect.objectContaining({ id, state: 'cancelled', warning: REFUSED }),
  ])
}

it('bounds both journal saves together with the draft drain to five seconds', async () => {
  vi.useFakeTimers()
  const save = vi.spyOn(SubmissionJournal.prototype, 'flush').mockImplementation(
    () => new Promise<boolean>(resolve => setTimeout(() => resolve(true), 4000)))
  try {
    const result = vi.fn()
    const stop = new WorkspacePresentation(vi.fn()).flush().then(result)
    await vi.advanceTimersByTimeAsync(4999)
    expect(save).toHaveBeenCalledTimes(2)
    expect(result).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(result).toHaveBeenCalledWith(false)
    await stop
  } finally { save.mockRestore(); vi.useRealTimers() }
})

it('comes back after a restart of the program, with its reason and once', async () => {
  await send(start(), 'm1')
  const record = blockedPrompt(MESSAGE, 'r1', Date.now())
  const second = await restart([record])
  await returned(second, 'm1')
  second.deliver('jsonl-entries', TAB, [record])
  await returned(second, 'm1')
})

it.each(['before', 'after'])('comes back when the record arrives %s the list of a restarted server', async (order) => {
  const run = start()
  await send(run, 'm1')
  run.deliver('session:submission', TAB, { id: 'm1', state: 'sending' })
  const record = [blockedPrompt(MESSAGE, 'r1', Date.now())]
  if (order === 'before') run.deliver('jsonl-entries', TAB, record)
  listed(run, [])
  if (order === 'after') run.deliver('jsonl-entries', TAB, record)
  await returned(run, 'm1')
})

it('sent again, waits for an answer of its own', async () => {
  const run = start()
  await send(run, 'm1')
  const record = blockedPrompt(MESSAGE, 'r1', Date.now())
  listed(run, [])
  run.deliver('jsonl-entries', TAB, [record])
  await returned(run, 'm1')
  await send(run, 'm2')
  // Its server is gone as well: only a row stored for it settles it.
  run.deliver('session:submission', TAB, { id: 'm2', state: 'uncertain' })
  run.deliver('jsonl-entries', TAB, [record])
  expect((await draft()).text).toBe('')
  expect(last(run, 'm2')).toMatchObject({ state: 'uncertain' })
  const row = { type: 'user', uuid: 'u2', timestamp: new Date().toISOString(), message: { content: MESSAGE } }
  run.deliver('jsonl-entries', TAB, [row])
  expect(last(run, 'm2')).toMatchObject({ committed: true })
})

it.each([false, true])('a stop before the journal drops it returns it once, its write failed: %s', async (fail) => {
  const run = start()
  await send(run, 'm1')
  const record = blockedPrompt(MESSAGE, 'r1', Date.now())
  const { spy, release } = holdWrites(fail)
  listed(run, [])
  run.deliver('jsonl-entries', TAB, [record])
  await returned(run, 'm1')
  if (fail) {
    release()
    await run.submissions.flush()
  }
  spy.mockRestore()
  expect(filed()).toEqual(['m1'])

  const next = await restart([record])
  expect(await draft()).toMatchObject({ text: 'look', attachments: [{ path: FILE }] })
  expect(next.views.filter((receipt) => receipt.rejected && receipt.warning)).toEqual([])
  release()
})

it('its place in the journal is freed although the first write failed', async () => {
  const run = start()
  await send(run, 'm1')
  const { spy, release } = holdWrites(true)
  listed(run, [])
  run.deliver('jsonl-entries', TAB, [blockedPrompt(MESSAGE, 'r1', Date.now())])
  release()
  await run.submissions.flush()
  spy.mockRestore()
  expect(filed()).toEqual(['m1'])
  await vi.waitFor(() => expect(filed()).toEqual([]), { timeout: 5000 })
  await returned(run, 'm1')
})

it('a card shown before a stop is offered again, once, with the newer text left alone', async () => {
  const run = start()
  await send(run, 'm1')
  await type('typed meanwhile')
  const record = blockedPrompt(MESSAGE, 'r1', Date.now())
  const { spy, release } = holdWrites(true)
  listed(run, [])
  run.deliver('jsonl-entries', TAB, [record])
  await run.drafts.busy?.(TAB)
  expect(last(run, 'm1')).toMatchObject({ kept: { bytes: 4 } })
  release()
  await run.submissions.flush()
  spy.mockRestore()
  expect(journal().submissions).toEqual([expect.objectContaining({ receipt: expect.not.objectContaining({ kept: expect.anything() }) })])

  const next = await restart([record])
  expect((await draft()).text).toBe('typed meanwhile')
  expect(next.submissions.keptIds(TAB)).toEqual(['m1'])
  expect(next.submissions.keptDraft(TAB, 'm1')).toMatchObject({ text: 'look', attachments: [{ path: FILE }] })
})
