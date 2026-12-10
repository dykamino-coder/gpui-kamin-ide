import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { NativeSubmissions } from './native-submissions'
import type { QueueEntry } from '../../../webview/shared/submission-queue'

// After a restart, a message that was on its way when KaminIDE stopped comes
// back as a receipt. If the CLI had already written it, the transcript the
// host keeps on disk shows it: the receipt is settled against that copy
// before any view sees it, instead of reading "Unconfirmed … delivery is
// uncertain" until the chat is woken and the server replays it.

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-submissions-restore-'))
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const config = { serverUrl: 'ws://synthetic.invalid', token: 'synthetic-not-a-credential' }

function host(chat: Map<string, string>, disk?: (tabId: string) => Promise<readonly QueueEntry[]>) {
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
    ...(disk ? { transcriptOnDisk: disk } : {}),
  })
  return { ledger, published }
}
const receipts = (frames: Array<{ channel?: string; args?: unknown[] }>, tabId: string) =>
  frames.filter((f) => f.channel === 'session:submission' && f.args?.[0] === tabId).map((f) => f.args?.[1] as any)
const shown = (published: Array<[string, ...unknown[]]>, tabId: string) =>
  receipts(published.map(([channel, ...args]) => ({ channel, args })), tabId)

/** A KaminIDE run that sent `text` and stopped before the receipt was settled. */
function sentBeforeRestart(text: string): number {
  const before = host(new Map([['tab-old', 'chat-a']]))
  const sentAt = Date.now()
  before.ledger.accept({ kind: 'send', channel: 'pty-submit-text', args: ['tab-old', text, 'm1'] })
  before.ledger.flush()
  return sentAt
}
const prompt = (text: string, at: number): QueueEntry => ({
  type: 'user',
  uuid: 'row-1',
  timestamp: new Date(at + 1000).toISOString(),
  message: { content: text },
})

it('a restored receipt the transcript on disk already shows is settled before any view sees it', async () => {
  const sentAt = sentBeforeRestart('run the migration tests')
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
  expect(after.ledger.accept({ kind: 'send', channel: 'pty-submit-text', args: ['tab-new', 'run the migration tests', 'm1'] })).toBe(false)
})

it('a restored receipt the transcript on disk does not show is shown as uncertain once checked', async () => {
  sentBeforeRestart('never reached the CLI')
  const after = host(new Map([['tab-new', 'chat-a']]), async () => [])
  after.ledger.bound('tab-new')
  await Promise.resolve()
  await Promise.resolve()
  const [restored] = receipts(after.ledger.snapshot(), 'tab-new')
  expect(restored).toMatchObject({ id: 'm1', state: 'uncertain', cancelable: false })
  expect(shown(after.published, 'tab-new').at(-1)).toMatchObject({ id: 'm1', state: 'uncertain' })
})
