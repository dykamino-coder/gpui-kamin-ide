import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('vscode', () => ({}))
vi.mock('@kaminide/host-compat', () => ({ ipcMain: { emit: () => {} } }))

import { pageHostOf, submissionsFor, testPage, type TestFrame } from './bridge-host.test-support'
import { catchUp } from './catch-up'

// Live 12.27: a browser page that connected was sent 363 messages in a row, 346
// of them receipts of messages that were over long ago, and the host answered
// no other chat for up to 1.7 s. The clock here moves by what is sent, so a
// loaded machine changes nothing.

const OVER = 400
const MS_PER_MESSAGE = 2
/** What the thread may do for one page before the others get their turn. */
const LONGEST_MS = 50

let clock = 0
beforeEach(() => {
  clock = 0
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
})
afterEach(() => { vi.restoreAllMocks() })

const turn = () => new Promise(resolve => setImmediate(resolve))

/** The host with `OVER` delivered messages in ten chats, one still on its way,
 *  a page that shows another chat, and a page about to connect. */
async function connecting(packs?: boolean) {
  const { host, attach, file } = pageHostOf()
  file({ submissions: await submissionsFor((channel, ...args) => host.broadcast(channel, ...args)) })
  for (let i = 0; i < OVER; i++)
    host.broadcast('session:submission', `chat-${i % 10}`, { id: `m${i}`, uuid: `u${i}`, text: `question ${i}`, state: 'read', committed: true })
  host.broadcast('session:submission', 'chat-1', { id: 'now', text: 'the running one', state: 'native' })
  await turn()
  const other = attach()
  const order: string[] = []
  const messages: Array<{ chars: number; frames: number }> = []
  const seen: TestFrame[] = []
  const page = testPage()
  page.view.postMessage.mockImplementation(async (frame: any) => {
    const frames = frame.kind === 'pack' ? frame.frames : [frame]
    messages.push({ chars: JSON.stringify(frame).length, frames: frames.length })
    clock += MS_PER_MESSAGE
    for (const each of frames) { seen.push(each); order.push('page') }
    return true
  })
  host.attach(page.view as never, 'chat', { windowed: true, ...(packs === undefined ? {} : { packs }) })
  host.setWebviewVisible(page.view as never, true)
  other.view.postMessage.mockImplementation(async (frame: any) => { if (frame.channel === 'jsonl-entries') order.push('other'); return true })
  const connect = () => catchUp(host as never, [page.view], { bracket: { recovery: null }, delivery: true })
  const receipts = () => seen.filter(frame => frame.channel === 'session:submission').map(frame => frame.args[1].id as string)
  return { host, page, seen, messages, order, connect, receipts }
}

/** Runs the event loop until the page has its whole snapshot, a row of the
 *  other chat in every turn. The longest stretch without a turn, in ms. */
async function untilConnected(f: Awaited<ReturnType<typeof connecting>>): Promise<number> {
  let longest = 0
  for (let i = 0; i < 1000 && !f.seen.some(frame => frame.channel === 'workspace:snapshot-end'); i++) {
    const before = clock
    await turn()
    longest = Math.max(longest, clock - before)
    f.host.broadcast('jsonl-entries', 'other', [{ uuid: `row-${i}` }])
  }
  return longest
}

it('a page of an older version gets every receipt in order, and other chats their rows meanwhile', async () => {
  const f = await connecting(false)
  f.connect()
  const longest = await untilConnected(f)
  expect(longest).toBeLessThan(LONGEST_MS)
  expect(f.receipts()).toEqual([...Array.from({ length: 10 }, (_, chat) => Array.from({ length: OVER / 10 }, (_, i) => `m${i * 10 + chat}`)
    .concat(chat === 1 ? ['now'] : []))].flat())
  expect(f.seen.at(-1)!.channel).toBe('workspace:snapshot-end')
  const between = f.order.slice(f.order.indexOf('page'), f.order.lastIndexOf('page'))
  expect(between.filter(who => who === 'other').length).toBeGreaterThan(10)
})

it('a page that connects gets its first state in one message, without the messages that are over', async () => {
  const f = await connecting()
  f.connect()
  await untilConnected(f)
  expect(f.messages[0]).toEqual({ chars: expect.any(Number), frames: 4 })
  expect(f.messages[0]!.chars).toBeLessThan(2048)
  expect(f.receipts()).toEqual(['now'])
  expect(f.seen.slice(0, 4).map(frame => frame.channel)).toEqual(['workspace:snapshot-start', 'tab:list-changed', 'session:submission', 'workspace:snapshot-end'])
})

it('a page that lost its connection hears how the messages it still shows as waiting ended, once', async () => {
  const f = await connecting(false)
  f.host.readsPacks(f.page.view as never, [['chat-3', 'm13'], ['chat-4', 'gone']])
  f.connect()
  await untilConnected(f)
  expect(f.receipts()).toEqual(['now', 'm13'])
  f.seen.length = 0
  f.connect()
  await untilConnected(f)
  expect(f.receipts()).toEqual(['now'])
})

it('a server that says again what is over tells the page nothing of it', async () => {
  const f = await connecting()
  f.connect()
  await untilConnected(f)
  f.seen.length = 0
  f.host.broadcast('session:submission', 'chat-3', { id: 'm3', uuid: 'u3', state: 'read', snapshot: true })
  f.host.broadcast('session:submission', 'chat-3', { id: 'm13', uuid: 'u13', state: 'read', localResponse: 'an answer after all' })
  await turn()
  expect(f.receipts()).toEqual(['m13'])
})

it('a page hears at its reveal how a message ended while it was hidden', async () => {
  const f = await connecting()
  f.host.setWebviewVisible(f.page.view as never, false)
  f.host.broadcast('session:submission', 'chat-1', { id: 'now', state: 'read', committed: true })
  f.host.setWebviewVisible(f.page.view as never, true)
  f.connect()
  await untilConnected(f)
  expect(f.receipts()).toEqual(['now'])
  expect(f.seen.find(frame => frame.channel === 'session:submission')!.args[1]).toMatchObject({ state: 'read', committed: true, snapshot: true })
})

it('a live event sent after the first state stays behind it, and a large record travels alone', async () => {
  const f = await connecting()
  const send = f.host.catchUpSink([f.page.view as never])
  const large = [{ uuid: 'large', text: 'x'.repeat(200_000) }]
  send('session:title', 'chat-1', 'before')
  send('jsonl-entries', 'chat-1', large)
  send('session:title', 'chat-1', 'after')
  send('session:usage', 'chat-1', { in: 1 })
  f.host.broadcast('session:activity', 'chat-1', { isWorking: true })
  for (let i = 0; i < 5; i++) await turn()
  expect(f.seen.map(frame => frame.channel)).toEqual(['session:title', 'jsonl-entries', 'session:title', 'session:usage', 'session:activity'])
  expect(f.messages).toHaveLength(4)
})