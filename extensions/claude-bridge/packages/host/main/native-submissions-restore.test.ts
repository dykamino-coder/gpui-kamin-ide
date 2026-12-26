import { flushStateWrites } from '../state-writer'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { NativeSubmissions } from './native-submissions'
import { WorkspaceDrafts } from '../draft-state'
import type { QueueEntry } from '@kamin/bridge-submissions'

// After a restart, a message that was on its way when KaminIDE stopped comes
// back as a receipt. If the CLI had already written it, the transcript the
// host keeps on disk shows it: the receipt is settled against that copy
// before any view sees it, instead of reading "Unconfirmed … delivery is
// uncertain" until the chat is woken and the server replays it.

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-submissions-restore-'))
})
afterEach(async () => { await flushStateWrites(); fs.rmSync(dir, { recursive: true, force: true }) })

const config = { serverUrl: 'ws://synthetic.invalid', token: 'synthetic-not-a-credential' }

function host(chat: Map<string, string>, disk?: (tabId: string) => Promise<readonly QueueEntry[]>, drafts?: WorkspaceDrafts) {
  const published: Array<[string, ...unknown[]]> = []
  const ledger = new NativeSubmissions({
    storageDir: () => dir,
    config: () => config,
    publish: (channel, ...args) => {
      published.push([channel, ...args])
      ledger.observe({ kind: 'event', channel, args })
    },
    entries: () => [],
    chat: (id) => chat.get(id) ?? id,
    returned: (id) => drafts?.returned(chat.get(id) ?? id),
    ...(disk ? { transcriptOnDisk: disk } : {}),
  })
  return { ledger, published }
}
const receipts = (frames: Array<{ channel?: string; args?: unknown[] }>, tabId: string) =>
  frames.filter((f) => f.channel === 'session:submission' && f.args?.[0] === tabId).map((f) => f.args?.[1] as any)
const shown = (published: Array<[string, ...unknown[]]>, tabId: string) =>
  receipts(published.map(([channel, ...args]) => ({ channel, args })), tabId)

/** A KaminIDE run that sent `text` and stopped before the receipt was settled. */
async function sentBeforeRestart(text: string): Promise<number> {
  const before = host(new Map([['tab-old', 'chat-a']]))
  const sentAt = Date.now()
  await before.ledger.accept({ kind: 'send', channel: 'pty-submit-text', args: ['tab-old', text, 'm1'] })
  await before.ledger.flush()
  return sentAt
}
const prompt = (text: string, at: number): QueueEntry => ({
  type: 'user',
  uuid: 'row-1',
  timestamp: new Date(at + 1000).toISOString(),
  message: { content: text },
})

it('only reads the local transcript for chats with uncertain deliveries', async () => {
  const sentAt = await sentBeforeRestart('check a single pending chat')
  const reads: string[] = []
  const after = host(new Map([['pending', 'chat-a']]), async (id) => {
    reads.push(id)
    return [prompt('check a single pending chat', sentAt)]
  })
  for (let i = 0; i < 40; i++) after.ledger.bound('idle-' + i)
  after.ledger.bound('pending')
  await Promise.resolve()
  expect(reads).toEqual(['pending'])
  expect(receipts(after.ledger.snapshot(), 'pending')[0]).toMatchObject({ committed: true })
  await after.ledger.flush()
  const again = host(new Map([['restored', 'chat-a']]), async (id) => {
    reads.push(id)
    return []
  })
  again.ledger.bound('restored')
  expect(reads).toEqual(['pending'])
})

it('a restored receipt the transcript on disk already shows is settled before any view sees it', async () => {
  const sentAt = await sentBeforeRestart('run the migration tests')
  let read!: (rows: readonly QueueEntry[]) => void
  const disk = new Promise<readonly QueueEntry[]>((resolve) => (read = resolve))
  const after = host(new Map([['tab-new', 'chat-a']]), () => disk)
  after.ledger.bound('tab-new')

  // While the disk copy is being read, no view is shown it as uncertain.
  expect(receipts(after.ledger.snapshot(), 'tab-new')).toEqual([])
  read([prompt('run the migration tests', sentAt)])
  await disk
  await Promise.resolve()

  expect(shown(after.published, 'tab-new').some((r) => r.state === 'uncertain' && !r.committed)).toBe(false)
  const [settled] = receipts(after.ledger.snapshot(), 'tab-new')
  expect(settled).toMatchObject({ id: 'm1', committed: true })
  // The barrier against a second delivery stays.
  expect(await after.ledger.accept({ kind: 'send', channel: 'pty-submit-text', args: ['tab-new', 'run the migration tests', 'm1'] })).toBe(false)
})

it('a restored receipt the transcript on disk does not show is shown as uncertain once checked', async () => {
  await sentBeforeRestart('never reached the CLI')
  const after = host(new Map([['tab-new', 'chat-a']]), async () => [])
  after.ledger.bound('tab-new')
  await Promise.resolve()
  await Promise.resolve()
  const [restored] = receipts(after.ledger.snapshot(), 'tab-new')
  expect(restored).toMatchObject({ id: 'm1', state: 'uncertain', cancelable: false })
  expect(shown(after.published, 'tab-new').at(-1)).toMatchObject({ id: 'm1', state: 'uncertain' })
})

it('keeps a rejected draft under its chat across tab id changes until resolved', async () => {
  const first = host(new Map([['old', 'chat-a']])).ledger
  const draft = { text: 'исходный текст', attachments: [{ name: 'a.png', path: '/w/a.png', ext: 'png' }] }
  await first.accept({ kind: 'send', channel: 'pty-submit-text', args: ['old', 'wire text', 'held', draft] })
  const rejected = { id: 'held', state: 'cancelled', rejected: true }
  first.observe({ kind: 'event', channel: 'session:submission', args: ['old', { ...rejected, kept: { bytes: Buffer.byteLength(draft.text) } }] })
  await first.flush()
  const second = host(new Map([['other', 'chat-b'], ['new', 'chat-a']])).ledger
  second.bound('other')
  expect(second.keptDraft('other', 'held')).toBeUndefined()
  second.bound('new')
  expect(second.keptDraft('new', 'held')).toEqual(draft)
  second.observe({ kind: 'event', channel: 'session:submission', args: ['new', { ...rejected, kept: null }] })
  await second.flush()
  const last = host(new Map([['last', 'chat-a']])).ledger
  last.bound('last')
  expect(last.keptDraft('last', 'held')).toBeNull()
})

it('reconciles the draft after a stop before the kept receipt was cleared', async () => {
  const store = () => new WorkspaceDrafts(dir, 'native', config.serverUrl, config.token)
  const first = host(new Map([['old', 'chat-a']])).ledger
  await first.accept({ kind: 'send', channel: 'pty-submit-text', args: ['old', 'hello', 'mid'] })
  first.observe({ kind: 'event', channel: 'session:submission',
    args: ['old', { id: 'mid', state: 'cancelled', rejected: true, kept: { bytes: 5 } }] })
  store().update('chat-a', 0, { text: 'hello', attachments: [] }, { kind: 'refusal', ids: ['mid'] })
  await first.flush()
  const second = host(new Map([['new', 'chat-a']]), undefined, store()).ledger
  second.bound('new')
  expect(second.keptDraft('new', 'mid')).toBeNull()
  expect(receipts(second.snapshot(), 'new')[0]).toMatchObject({ state: 'cancelled', kept: null })
  expect(store().get('chat-a')).not.toHaveProperty('returned')
})
