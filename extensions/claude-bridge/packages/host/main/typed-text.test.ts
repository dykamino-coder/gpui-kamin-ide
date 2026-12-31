import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushStateWrites } from '../state-writer'

const ipc = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => unknown>() }))
vi.mock('@kaminide/host-compat', () => ({
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => ipc.handlers.set(channel, fn) },
}))
import { registerDraftsIPC } from './ipc/drafts'
import { written } from '@kamin/bridge-contracts/typed-keys'
import { TypedText } from './typed-text'

let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'typed-text-')); ipc.handlers.clear() })
afterEach(async () => { await flushStateWrites(); fs.rmSync(dir, { recursive: true, force: true }) })

const config = { serverUrl: 'ws://synthetic.invalid', token: 'synthetic-not-a-credential' }
const call = (channel: string, ...args: unknown[]) => ipc.handlers.get(channel)!({}, ...args)
const draft = (tab: string) => (call('workspace:draft:get', tab) as { value: { text: string } }).value.text

/** The program over `dir`. The tabs are new at every start, the chat stays. */
function start(tab: string) {
  const published = vi.fn(), notice = vi.fn()
  const drafts = registerDraftsIPC({ storageDir: () => dir, config: () => config, tabIds: () => [tab], published, notice })
  drafts.useChats({ key: () => 'the-chat', live: () => ['the-chat'] })
  return { typed: new TypedText(() => drafts), published, notice, drafts }
}

it('puts the text into the draft of a chat no page shows, and tells the pages', async () => {
  const { typed, published } = start('tab-1')
  expect(await typed.keep('tab-1', 'typed:1:1', 'for this chat')).toBe(true)
  expect(draft('tab-1')).toBe('for this chat')
  expect(published).toHaveBeenCalledTimes(1)
})

it('takes the same text once, however often it is asked, also after a new start', async () => {
  const { typed } = start('tab-1')
  const twice = [typed.keep('tab-1', 'typed:1:1', 'once'), typed.keep('tab-1', 'typed:1:1', 'once')]
  expect(await Promise.all(twice)).toEqual([true, true])
  expect(await typed.keep('tab-1', 'typed:1:1', 'once')).toBe(true)
  await flushStateWrites()
  expect(await start('tab-2').typed.keep('tab-2', 'typed:1:1', 'once')).toBe(true)
  expect(draft('tab-2')).toBe('once')
  expect(await start('tab-2').typed.keep('tab-2', 'typed:1:2', 'and more')).toBe(true)
  expect(draft('tab-2')).toContain('and more')
})

it('leaves what stands in the draft there', async () => {
  const { typed } = start('tab-1')
  await call('workspace:draft:update', 'tab-1', 0, { text: 'an older thought', attachments: [] })
  await typed.keep('tab-1', 'typed:1:1', 'typed now')
  expect(draft('tab-1')).toBe('typed now\nan older thought')
})

it('says no when the draft cannot be written, and takes the text the next time', async () => {
  const { drafts, notice } = start('tab-1')
  const put = vi.fn(drafts.returnQueue).mockResolvedValueOnce(false)
  const typed = new TypedText(() => ({ ...drafts, returnQueue: put }))
  expect(await typed.keep('tab-1', 'typed:1:1', 'kept')).toBe(false)
  expect(await typed.keep('tab-1', 'typed:1:1', 'kept')).toBe(true)
  expect(draft('tab-1')).toBe('kept')
  expect(notice).not.toHaveBeenCalled()
  expect(await new TypedText(() => undefined).keep('tab-1', 'typed:1:2', 'x')).toBe(false)
})
it('keeps what a console could not send as one text, without its Enter', async () => {
  const { typed } = start('tab-1')
  for (const key of ['\x1b[I', 'l', 'x', '\x7f', 's', ' ', 'я', '\r', '\x1b[?1;2c', '\x03']) typed.notSent('tab-1', key)
  await vi.waitFor(() => expect(draft('tab-1')).toBe('ls я'))
  typed.notSent('tab-1', '\x1b[O')
  typed.notSent('tab-1', '\r')
  await new Promise(resolve => setTimeout(resolve, 400))
  expect(draft('tab-1')).toBe('ls я')
})

it('says that something is only in memory until the disk has it', async () => {
  const { drafts } = start('tab-1')
  const put = vi.fn(drafts.returnQueue).mockResolvedValueOnce(false)
  const typed = new TypedText(() => ({ ...drafts, returnQueue: put }))
  expect(await TypedText.kept()).toBe(true)
  typed.notSent('tab-1', 'half')
  expect(await TypedText.kept()).toBe(false)
  await vi.waitFor(async () => expect(await TypedText.kept()).toBe(true), 4000)
  expect(draft('tab-1')).toBe('half')
})

it('reads a paste, and nothing of a sequence', () => {
  expect(written('', '\x1b[200~one\r\ntwo\x1b[201~')).toBe('one\ntwo')
  expect(written('ab', '\x1b[A\x1bOB\x1b]0;title\x07\x1b')).toBe('ab')
})
