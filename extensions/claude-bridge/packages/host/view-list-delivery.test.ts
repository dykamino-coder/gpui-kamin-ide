import { expect, it, vi } from 'vitest'
import { AttachedViews } from './attached-views'
import { ViewFeed } from './view-feed'
import type { HostFrame } from '@kamin/bridge-contracts/workspace-protocol'

vi.mock('vscode', () => ({}))
vi.mock('@kaminide/host-compat', () => ({}))

const list = (missing: boolean, revision: number) => ({
  kind: 'event', channel: 'tab:list-changed', args: [[{ id: 'a', missing }], revision, 'g'],
}) as HostFrame

function page() {
  const views = new AttachedViews()
  const view = { outdated: false } as never
  views.attach(view, 'chat', { one: { chat: () => 'a' } })
  const replies: ((ok: boolean) => void)[] = []
  const send = () => new Promise<boolean>(resolve => replies.push(resolve))
  const stream = (_: unknown, frame: HostFrame, done: (ok: boolean) => void) => {
    lists.push(frame.args)
    replies.push(done)
  }
  const lists: unknown[] = []
  const feed = new ViewFeed(views, { send, stream } as never, () => {})
  feed.onNeeded = pages => feed.run(pages, push => push('tab:list-changed', [{ id: 'a', missing: false }], 10, 'g'))
  const reply = async (i: number, accepted = true) => { replies[i]!(accepted); await Promise.resolve() }
  const show = (visible: boolean) => feed.setVisible(view, visible)
  return { feed, view, reply, show, lists, replies }
}

it.each(['before reveal', 'after reveal', 'after catch-up'] as const)(
  'folder returns while the missing-folder list is pending, acknowledged %s', async when => {
    const { feed, reply, show, lists, replies } = page()
    feed.post(list(false, 1))
    await reply(0)
    feed.post(list(true, 2))
    show(false)
    feed.post(list(false, 3))
    if (when === 'before reveal') await reply(1)
    show(true)
    expect(lists).toHaveLength(1)
    if (when === 'after reveal') await reply(1)
    await reply(2)
    if (when === 'after catch-up') await reply(1)
    show(false)
    feed.post(list(false, 11))
    show(true)
    expect(replies).toHaveLength(3)
  },
)

for (const olderFirst of [true, false]) for (const oldAccepted of [true, false]) for (const latestAccepted of [true, false]) {
  it(`ordered lists, older first ${olderFirst}, accepted ${oldAccepted}/${latestAccepted}`, async () => {
    const { feed, reply, show, lists, replies } = page()
    feed.post(list(true, 1))
    feed.post(list(false, 2))
    show(false)
    feed.post(list(false, 3))
    if (olderFirst) await reply(0, oldAccepted)
    await reply(1, latestAccepted)
    if (!olderFirst) await reply(0, oldAccepted)
    show(true)
    expect(lists).toHaveLength(latestAccepted ? 0 : 1)
    if (!latestAccepted) await reply(2)
    show(false)
    feed.post(list(false, 11))
    show(true)
    expect(replies).toHaveLength(latestAccepted ? 2 : 3)
  })
}

it('an unrelated missed event cannot hide the refusal of the last list', async () => {
  const { feed, reply, show, lists } = page()
  feed.post(list(false, 1))
  show(false)
  feed.post({ kind: 'event', channel: 'session:activity', args: ['a', { state: 'idle' }] } as HostFrame)
  await reply(0, false)
  show(true)
  expect(lists).toHaveLength(1)
})

it('a refused direct list after reveal retries, a reply from the previous page cannot replace it', async () => {
  const { feed, view, reply, show, lists } = page()
  const old = feed.give(view, list(true, 1))
  feed.restarted(view)
  const next = feed.give(view, list(false, 2))
  show(false)
  feed.post(list(false, 3))
  show(true)
  expect(lists).toHaveLength(0)
  await reply(1, false)
  expect(await next).toBe(false)
  expect(lists).toHaveLength(1)
  await reply(2)
  await reply(0)
  expect(await old).toBe(true)
  show(false)
  feed.post(list(false, 11))
  show(true)
  expect(lists).toHaveLength(1)
})
