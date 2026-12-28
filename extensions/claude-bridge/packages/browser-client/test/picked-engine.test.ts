// The address of a message names the engine the person picked last, whatever the
// tab list still says: the list learns of a move after the chat's session does.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SubmissionOutbox } from '../src/submission-outbox.js'

const list = (engine: string, next?: string) =>
  [[{ id: 'tab', chatKey: 'chat', conversationId: 'c', cwd: '/w', engine, ...(next && { goesTo: { engine: next } }) }]]

function page() {
  const data = new Map<string, string>()
  const store = {
    get length() { return data.size },
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value) },
    removeItem: (key: string) => { data.delete(key) },
  }
  const posts: [string, string][] = [], returned: string[] = []
  const box = new SubmissionOutbox({
    submissionStorage: () => store,
    admission: async () => false,
    async returnSubmission(args) { returned.push(args[2]) },
  }, 'ws://fixture/bridge', {
    submit: args => { posts.push([args[2], (args[4] as { engine: string }).engine]) },
    action() {}, cancel() {}, buffered: () => 0, restart() {},
  })
  const open = (engine: string, next?: string) => {
    assert.ok(box.open('owner', () => {}))
    box.heard('tab:list-changed', list(engine, next))
    box.heard('workspace:snapshot-end')
  }
  open('codex')
  return { box, open, posts, returned,
    pick: (engine: string) => assert.equal(box.remember('change-model', ['tab', 'model', engine]), false),
    send: (id: string) => box.remember('pty-submit-text', ['tab', id, id]),
    session: (data: object) => box.heard('session-restarted', ['tab', data]),
    accepted: (id: string) => box.heard('session:submission', ['tab', { id, state: 'queued' }]),
    settled: () => new Promise(resolve => setImmediate(resolve)) }
}

test('a message goes to the picked engine at every moment of the move', async t => {
  const p = page()
  t.after(() => p.box.stop())
  const send = (id: string) => { p.send(id); p.accepted(id) }
  p.pick('claude')
  send('picked')
  p.session({ sessionId: 's1', engine: 'codex', leaving: true })
  send('opened')
  // The chat opened before the host read the pick: that is no answer to it.
  p.session({ sessionId: 's1', engine: 'codex' })
  p.box.heard('tab:list-changed', list('codex'))
  send('listed')
  p.session({ sessionId: 's2', engine: 'claude' })
  send('moved')
  p.box.heard('tab:list-changed', list('claude'))
  send('named')
  await p.settled()
  assert.deepEqual(p.posts, ['picked', 'opened', 'listed', 'moved', 'named'].map(id => [id, 'claude']))
  assert.deepEqual(p.returned, [])
})

test('the pick takes along what still waits on the page', async t => {
  const p = page()
  t.after(() => p.box.stop())
  p.send('first')
  p.send('second')
  p.pick('claude')
  p.accepted('first')
  await p.settled()
  assert.deepEqual(p.posts, [['first', 'codex'], ['second', 'claude']])
  assert.deepEqual(p.returned, [])
})

test('a refused pick gives back what was written for it, and the next message is for the engine that stays', async t => {
  const p = page()
  t.after(() => p.box.stop())
  p.pick('claude')
  p.send('first')
  p.send('second')
  p.session({ inPlace: true, engineNotice: 'Claude is not available.' })
  await p.settled()
  // The page puts them back in the order they were written in.
  assert.deepEqual(p.returned.sort(), ['first', 'second'])
  p.send('third')
  assert.deepEqual(p.posts.at(-1), ['third', 'codex'])
})

test('a page that connects again, or another one, learns of the pick from the tab list', async t => {
  const p = page()
  t.after(() => p.box.stop())
  p.pick('claude')
  p.box.stop()
  p.send('offline')
  p.open('codex', 'claude')
  p.accepted('offline')
  p.send('one')
  assert.deepEqual(p.posts, [['offline', 'claude'], ['one', 'claude']])
  assert.deepEqual(p.returned, [])
})

test('a pick the host named ends once its tab list does not name it any more', async t => {
  const p = page()
  t.after(() => p.box.stop())
  p.send('first')
  p.send('second')
  p.box.heard('tab:list-changed', list('codex', 'claude')) // picked in another window
  p.accepted('first')
  p.accepted('second')
  p.box.heard('tab:list-changed', list('codex'))
  p.send('third')
  assert.deepEqual(p.posts, [['first', 'codex'], ['second', 'claude'], ['third', 'codex']])
  assert.deepEqual(p.returned, [])
})

for (const back of ['the person picks the first engine again', 'the page connects again'])
  test('a pick does not outlive its end: ' + back, async t => {
    const p = page()
    t.after(() => p.box.stop())
    p.pick('claude')
    if (back.startsWith('the page')) { p.box.stop(); p.open('codex') } else p.pick('codex')
    p.send('one')
    await p.settled()
    assert.deepEqual(p.posts, [['one', 'codex']])
    assert.deepEqual(p.returned, [])
  })
