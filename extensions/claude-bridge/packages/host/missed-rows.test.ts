import { expect, it, vi } from 'vitest'
vi.mock('vscode', () => ({}))
const ipc = vi.hoisted(() => ({ on: undefined as ((event: { replay: (tab: string, painted: boolean) => void }, tab: string) => void) | undefined }))
vi.mock('@kaminide/host-compat', () => ({ ipcMain: { emit: (channel: string, event: never, tab: string) => { if (channel === 'jsonl:request-replay') ipc.on?.(event, tab) } } }))

import { pageHostOf, settle, type TestFrame as Frame } from './bridge-host.test-support'
import { catchUp, resyncParts } from './catch-up'

type Send = (channel: string, ...args: unknown[]) => void
type Row = { uuid: string }

/** Two chats, `b` in front; a page keeps the rows it was given, as the chat does. */
function stand() {
  const rows: Record<string, Row[]> = { a: [], b: [] }
  const state = { front: 'b' }
  const { host, attach } = pageHostOf({ tabs: {
    tabListSnapshot: () => ({ tabs: [{ id: 'a' }, { id: 'b' }], revision: 1, generation: 1 }),
    activeSwitch: () => ({ tabId: state.front, seq: 1, generation: 1 }),
    getConnection: (id: string) => rows[id] && {
      replayJsonlToRenderer: ({ to }: { to: Send }) => {
        to('jsonl-status', id, { status: 'watching', replayComplete: false })
        for (const row of [...rows[id]!]) to('jsonl-entries', id, [row])
        to('jsonl-status', id, { status: 'watching', replayComplete: true })
      },
    },
  } })
  host.setResyncHandler(views => { host.runResync(views, send => catchUp(host as never, views, resyncParts(state.front), send)) })
  ipc.on = (event, tab) => event.replay(tab, true)
  const page = (visible: boolean) => {
    const got: string[] = [], told: unknown[][] = []
    const { view, say } = attach('chat', undefined, async (frame: Frame) => {
      const [id, value] = frame.args as [string, Row[]]
      if (frame.channel === 'jsonl-entries') for (const row of value) if (!got.includes(`${id}:${row.uuid}`)) got.push(`${id}:${row.uuid}`)
      if (frame.channel === 'jsonl-missed') told.push(frame.args as unknown[])
      return true
    })
    host.setWebviewVisible(view as never, visible)
    return { view: view as never, say, got, told }
  }
  const write = (id: string, uuid: string) => { rows[id]!.push({ uuid }); host.broadcast('jsonl-entries', id, [{ uuid }]) }
  return { host, state, page, write }
}

it('a page hears which chats went on while it was hidden, and gets the whole of one it asks for', async () => {
  const f = stand()
  const page = f.page(true)
  await settle()
  f.write('a', '1'); f.write('b', '1')
  await settle()
  f.host.setWebviewVisible(page.view, false)
  // Another page draws them: that says nothing of this one.
  const beside = f.page(true)
  f.write('a', '2'); f.write('a', '3')
  await settle()
  expect(beside.got).toEqual(expect.arrayContaining(['a:2', 'a:3']))
  f.host.setWebviewVisible(page.view, true)
  await settle()
  expect(page.told[0]).toEqual([['a'], true])
  expect(page.got).toEqual(['a:1', 'b:1'])
  // The chat goes on as the page asks.
  page.say({ kind: 'send', channel: 'jsonl:request-replay', args: ['a'] })
  f.write('a', '4')
  await settle()
  f.write('a', '5')
  await settle()
  expect(page.got.filter(row => row.startsWith('a'))).toEqual(['a:1', 'a:2', 'a:3', 'a:4', 'a:5'])
  // Told once: what it holds now is whole.
  f.host.setWebviewVisible(page.view, false)
  f.host.setWebviewVisible(page.view, true)
  await settle()
  expect(page.told.length).toBeLessThanOrEqual(2)
})

it('the chat in front comes by itself', async () => {
  const f = stand()
  const page = f.page(true)
  await settle()
  f.host.setWebviewVisible(page.view, false)
  f.write('b', '1'); f.write('b', '2')
  f.host.setWebviewVisible(page.view, true)
  await settle()
  expect(page.told).toEqual([[['b'], true]])
  expect(page.got).toEqual(['b:1', 'b:2'])
})
