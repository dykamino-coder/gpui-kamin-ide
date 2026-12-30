import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { flushStateWrites } from '../state-writer'
import { NativeSubmissions } from './native-submissions'

it.each([true, false])('returns only withdrawn and local prompts to a new native tab, restart = %s', async restart => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'closing-queue-'))
  const target = { engine: 'original', cwd: '/project', conversation: 'chat', session: 'session' as string | undefined }
  const send = vi.fn(() => true), restore = vi.fn(() => true)
  const open = (tab: string) => {
    const ledger = new NativeSubmissions({
      storageDir: () => dir, config: () => ({ serverUrl: 'ws://synthetic.invalid' }),
      chat: () => 'saved', publish() {}, entries: () => [],
      delivery: { target: () => target, send, restore, rescue: () => 'other', wake() {}, steer() {} },
    })
    ledger.bound(tab)
    return ledger
  }
  const attachment = { path: '/project/file.txt', name: 'file.txt', ext: 'txt' }
  const submit = (ledger: NativeSubmissions, id: string) =>
    ledger.submitMessage('old', 'expanded ' + id, id,
      { source: { text: id, attachments: [attachment] }, draft: undefined, accepted() {} })
  try {
    const ledger = open('old')
    for (const id of ['first', 'committed', 'unknown', 'last']) await submit(ledger, id)
    ledger.observe({ kind: 'event', channel: 'session:submission',
      args: ['old', { id: 'committed', state: 'read', committed: true }] })
    target.session = undefined
    await submit(ledger, 'local')
    target.session = 'session'
    const transfer = ledger.delivery!.closingQueue('old', 'session')!
    ledger.observe({ kind: 'event', channel: 'tab:closed', args: ['old'] })
    if (!restart) {
      ledger.bound('reopened')
      await ledger.flush()
      expect(restore).not.toHaveBeenCalled()
    }
    transfer(['last', 'committed', 'first'])
    await ledger.flush()

    const reopened = restart ? open('reopened') : ledger
    const ordered = ['first', 'last', 'local']
    await vi.waitFor(() => expect(restore).toHaveBeenCalledWith('reopened',
      ordered.map(text => ({ text, attachments: [attachment] })), ordered, false))
    expect(reopened.submissionDraft('reopened', 'unknown')).toEqual({ text: 'unknown', attachments: [attachment] })
    await reopened.flush()
    expect(restore).toHaveBeenCalledOnce()
    expect(send).toHaveBeenCalledTimes(4)
  } finally {
    await flushStateWrites()
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6 })
  }
})

it.each([
  { chat: 'chat', restart: false }, { chat: 'chat', restart: true }, { chat: '', restart: false },
])('a prompt written without a connection stays with its closed chat, or gets a tab when nothing can reopen it: %o', async ({ chat, restart }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'closing-offline-'))
  const target = { engine: 'original', model: 'chosen', effort: 'low', cwd: '/project', conversation: chat, session: undefined }
  const send = vi.fn(() => true), restore = vi.fn(() => true), rescue = vi.fn(() => 'other')
  const open = (tab: string) => {
    const ledger = new NativeSubmissions({
      storageDir: () => dir, config: () => ({ serverUrl: 'ws://synthetic.invalid' }),
      chat: () => 'saved', publish() {}, entries: () => [],
      delivery: { target: () => target, send, restore, rescue, wake() {}, steer() {} },
    })
    ledger.bound(tab)
    return ledger
  }
  const source = { text: 'offline', attachments: [{ path: '/project/file.txt', name: 'file.txt', ext: 'txt' }] }
  try {
    const ledger = open('old')
    await ledger.submitMessage('old', 'expanded', 'offline', { source, draft: undefined, accepted() {} })
    ledger.observe({ kind: 'event', channel: 'tab:closed', args: ['old'] })
    await ledger.flush()
    if (!chat) {
      await vi.waitFor(() => expect(restore).toHaveBeenCalledExactlyOnceWith('other', [source], ['offline'], false))
      expect(rescue).toHaveBeenCalledExactlyOnceWith({ cwd: '/project', engine: 'original', model: 'chosen', effort: 'low' })
      return
    }
    expect(rescue).not.toHaveBeenCalled()
    expect(restore).not.toHaveBeenCalled()

    const reopened = restart ? open('reopened') : ledger
    if (!restart) ledger.bound('reopened')
    await vi.waitFor(() => expect(restore).toHaveBeenCalledExactlyOnceWith('reopened', [source], ['offline'], false))
    await reopened.flush()
    expect(send).not.toHaveBeenCalled()
  } finally {
    await flushStateWrites()
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6 })
  }
})
