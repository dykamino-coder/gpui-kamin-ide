// The page shows the person's message until its row is in the chat. Told that
// the row is stored before the row itself came, it showed neither for a frame.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('vscode', () => ({}))
vi.mock('@kaminide/host-compat', () => ({ ipcMain: { emit: () => {} } }))
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { KNOWN_ENGINES } from '@kamin/bridge-contracts/types'
import { JsonlBatcher } from '@kamin/bridge-client/host'
import { pageHostOf, settle, submissionsFor } from './bridge-host.test-support'

let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'own-message-')) })
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

async function chat(engine: string) {
  const { host, attach, file } = pageHostOf()
  const { seen } = attach()
  const send = (channel: string, ...args: unknown[]) => host.broadcast(channel, ...args)
  const entries: object[] = []
  const batcher = new JsonlBatcher({ webContents: { send }, isDestroyed: () => false } as never, 't')
  const submissions = await submissionsFor(send, dir, { entries: () => entries as never, rowsComing: () => batcher.holdsMainRows })
  file({ submissions })
  host.broadcast('tab:created', { id: 't', engine })
  const text = (id: string) => `message ${id}`
  return {
    receipt: (id: string, more: object) => send('session:submission', 't', { id, text: text(id), ...more }),
    /** The chat's tab keeps the row at once and gives it to the pages with the batch. */
    row: (id: string, _ord: number) => {
      const row = { type: 'user', uuid: `row-${id}`, _ord, engine, message: { role: 'user', content: text(id) } }
      entries.push(row)
      batcher.queueMain([row])
    },
    batch: () => batcher.flushMain(),
    /** The batch is dropped, and the rows come again with the history. */
    again: () => { batcher.clear(); batcher.queueMain(entries) },
    flush: () => submissions.flush(),
    /** What the page was told, in order. */
    told: async () => {
      await settle()
      return seen.splice(0).flatMap(({ channel, args }) =>
        channel === 'jsonl-entries' ? args[1].map((row: { uuid: string }) => row.uuid)
          : channel === 'session:submission' && args[1].id ? [`${args[1].id} ${args[1].committed ? 'stored' : args[1].state}`] : [])
    },
  }
}

it.each(KNOWN_ENGINES.map(({ id }) => id))('%s: a message is told as stored behind its row', async engine => {
  const { receipt, row, batch, told, flush } = await chat(engine)
  receipt('a', { state: 'sending' })
  receipt('b', { state: 'queued' })
  receipt('a', { state: 'read', uuid: 'row-a' })
  row('a', 1)
  receipt('b', { state: 'sending' }) // the next one moves on while the row waits for its batch
  expect(await told()).toEqual(['a sending', 'b queued', 'a read', 'b sending'])
  batch()
  expect(await told()).toEqual(['row-a', 'a stored'])
  // The row came before its receipt: the page has it, and the message ends with the receipt.
  row('b', 2)
  batch()
  receipt('b', { state: 'read', uuid: 'row-b' })
  expect((await told()).sort()).toEqual(['b read', 'b stored', 'row-b'])
  await flush()
})

it('a receipt that came while another row waited is settled when that row goes', async () => {
  const { receipt, row, batch, told, flush } = await chat('claude')
  receipt('a', { state: 'sending' })
  row('a', 1)
  batch()
  row('other', 2)
  receipt('a', { state: 'read', uuid: 'row-a' })
  expect(await told()).toEqual(['a sending', 'row-a', 'a read'])
  batch()
  expect(await told()).toEqual(['row-other', 'a stored'])
  await flush()
})

it('a row that was lost on its way settles the message when the history brings it', async () => {
  const { receipt, row, batch, again, told, flush } = await chat('antigravity')
  receipt('a', { state: 'read', uuid: 'row-a' })
  row('a', 1)
  receipt('b', { state: 'sending' })
  again()
  expect(await told()).toEqual(['a read', 'b sending'])
  batch()
  expect(await told()).toEqual(['row-a', 'a stored'])
  await flush()
})
