// A message and a pick of another engine, on a chat that is still being opened:
// the message goes to the picked engine, once, and leaves the input. Only a
// refused pick gives it back, as one copy.
import assert from 'node:assert/strict'
import { setTimeout as pause } from 'node:timers/promises'
import { test, type TestContext } from 'node:test'
import { browser, conversationId, fixture, tab } from './fixtures/delivery.js'

const TEXT = 'which berth did I tell you'

async function opening(t: TestContext) {
  const f = await fixture(t)
  const host = await f.start()
  const { state } = await host.invoke('workspace:draft:get', tab).then((state: any) => ({ state }))
  await host.invoke('workspace:draft:update', tab, state.revision, { text: TEXT, attachments: [] })
  const pick = (model = 'gpt-6.3-astra', engine = 'codex') => host.send('change-model', tab, model, engine)
  // Every page names the engine the chat is on, not the one it goes to.
  const submit = () => host.send('pty-submit-text', tab, TEXT, 'one', undefined, { conversationId, engine: 'claude', cwd: f.root })
  // The pick opens the chat anew, without a start of the engine it leaves.
  let peer = host.peer
  const created = async (engine = 'claude', sessionId = 'session') => {
    const old = peer
    await pause(200) // a second pick opens the chat once more
    peer = (await f.frame('session:resume', r => r.peer !== old && r.peer.readyState === 1)).peer
    peer.send(JSON.stringify({ type: 'session:created', sessionId, engine, cliPending: true }))
  }
  const cut = () => peer.terminate()
  const notices = () => host.frames.filter(r => r.channel === 'workspace:draft:notice')
  const progress = (step: string) => peer.send(JSON.stringify({ type: 'session:engine-switch-progress', step }))
  const moved = async (picks = 1, identity: object = {}) => {
    await f.frame('session:switch-engine', () => f.wires.filter(w => w.type === 'session:switch-engine').length === picks)
    peer.send(JSON.stringify({ type: 'session:restarted', sessionId: 'session2', engine: 'codex', model: 'gpt-6.3-astra', historyKept: true, ...identity }))
    await host.wait(r => r.channel === 'session-restarted' && r.args[1].sessionId === 'session2', 'the switch')
  }
  const refused = async () => {
    await f.frame('session:switch-engine')
    peer.send(JSON.stringify({ type: 'session:engine-switch-failed', error: 'ChatGPT is not available.' }))
  }
  const draft = async () => (await host.invoke('workspace:draft:get', tab)).value.text
  const settled = async (text: string) => {
    const end = Date.now() + 5000
    while (await draft() !== text && Date.now() < end) await pause(20)
    await pause(300)
    assert.equal(await draft(), text)
  }
  /** The page with its own queue: every frame reaches the queue first, then the page acts on it. */
  const page = async (act: (channel: string, data: any, submit: () => void) => void) => {
    let late = false
    // `late`: the message is on its way to the host while the chat moves.
    const box = browser(t, args => { if (late) sending = args; else host.send('pty-submit-text', ...args) })
    let sending: unknown[] | undefined
    const post = (channel: string, ...args: unknown[]) => { if (!box.remember(channel, args)) host.send(channel, ...args) }
    const connect = async () => {
      assert.ok(box.open('owner', () => {}))
      box.heard('tab:list-changed', [await host.invoke('tab:list')])
      box.heard('workspace:snapshot-end')
    }
    await connect()
    host.page.on('message', raw => {
      const frame = JSON.parse(raw.toString())
      for (const part of frame.kind === 'pack' ? frame.frames : [frame]) {
        if (part.kind !== 'event') continue
        box.heard(part.channel, part.args)
        act(part.channel, part.args[1], () => post('pty-submit-text', tab, TEXT, 'one'))
      }
    })
    return { pick: () => post('change-model', tab, 'gpt-6.3-astra', 'codex'),
      /** The page loses the host and finds it again. */
      reconnect: async () => { box.stop(); await connect() },
      sendLate: () => { late = true; post('pty-submit-text', tab, TEXT, 'one') },
      arrive: () => host.send('pty-submit-text', ...sending!) }
  }
  return { f, host, pick, submit, page, created, cut, progress, moved, refused, settled, notices }
}

const queued = (o: Awaited<ReturnType<typeof opening>>) => o.host.receipt('one', 'queued')

for (const order of ['the pick, then the message', 'the message, then the pick', 'two picks around the message'])
  test('before the chat opens: ' + order, async t => {
    const o = await opening(t)
    if (order.startsWith('two')) o.pick('gemini-3-pro', 'antigravity')
    if (order.startsWith('the pick')) o.pick()
    o.submit()
    await queued(o)
    if (!order.startsWith('the pick')) o.pick()
    await o.created()
    await o.moved()
    await o.f.wire('one')
    await o.settled('')
    assert.deepEqual(o.f.sent(), ['one'])
    assert.equal(o.notices().length, 0)
  })

test('while the chat moves: accepting the message takes longer than the switch', async t => {
  const o = await opening(t)
  o.pick()
  await o.created()
  await o.f.frame('session:switch-engine')
  const write = await o.host.hold()
  o.submit()
  await write.began()
  await o.moved()
  write.end()
  await o.f.wire('one')
  await o.settled('')
  assert.deepEqual(o.f.sent(), ['one'])
})

// Live: the page kept the message until the chat was drawn, and let it go on the
// event of the move, before the tab list named the new engine.
test('the page holds the message until the chat has moved', async t => {
  const o = await opening(t)
  let held = true
  const page = await o.page((channel, data, submit) => {
    if (!held || channel !== 'session-restarted' || data.leaving) return
    held = false
    submit()
  })
  page.pick()
  await o.created()
  await o.moved()
  await o.f.wire('one')
  await o.settled('')
  assert.deepEqual(o.f.sent(), ['one'])
  assert.equal(o.notices().length, 0)
})

// Live too: a connection is lost right after the pick and found again, the message is
// written then, and the chat moves while the message is on its way to the host.
for (const lost of ['the server', 'the page'])
  test(`the pick, ${lost} is lost and found, then the message`, async t => {
    const o = await opening(t)
    const page = await o.page(() => {})
    page.pick()
    await o.created()
    await o.f.frame('session:switch-engine')
    if (lost === 'the page') await page.reconnect()
    else {
      o.cut()
      await o.host.wait(r => r.channel === 'connection-state-changed' && r.args[1].status !== 'authenticated', 'the loss')
    }
    page.sendLate()
    if (lost === 'the page') await o.moved()
    else {
      await o.created('codex', 'session3')
      await o.host.wait(r => r.channel === 'session-restarted' && r.args[1].sessionId === 'session3', 'the chat is back')
    }
    page.arrive()
    await o.f.wire('one')
    await o.settled('')
    assert.deepEqual(o.f.sent(), ['one'])
    assert.equal(o.notices().length, 0)
  })

for (const moment of ['before the connection drops', 'after the connection drops'])
  for (const moved of [true, false])
    test(`a message ${moment} between the pick and its answer; the server ${moved ? 'moved' : 'did not move'} the chat`, async t => {
      const o = await opening(t)
      o.pick()
      await o.created()
      await o.f.frame('session:switch-engine')
      if (moment.startsWith('before')) {
        o.submit()
        await queued(o)
      }
      o.cut()
      if (moment.startsWith('after')) o.submit()
      await o.created(moved ? 'codex' : 'claude', 'session3')
      if (!moved) await o.moved(2)
      await o.f.wire('one')
      await o.settled('')
      assert.deepEqual(o.f.sent(), ['one'])
      assert.equal(o.notices().length, 0)
    })

test('a pick whose answer is lost twice ends as a refused one', async t => {
  const o = await opening(t)
  o.pick()
  await o.created()
  await o.f.frame('session:switch-engine')
  o.submit()
  await queued(o)
  for (const [picks, id] of [[2, 'session3'], [3, 'session4']] as const) {
    o.cut()
    await o.created('claude', id)
    if (picks === 2) await o.f.frame('session:switch-engine', () => o.f.wires.filter(w => w.type === 'session:switch-engine').length === 2)
  }
  await o.host.wait(r => r.channel === 'session-restarted' && /connection was lost/.test(r.args[1].engineNotice), 'the refusal')
  await o.settled(TEXT)
  assert.deepEqual(o.f.sent(), [])
  assert.equal(o.notices().length, 1)
})

for (const writing of [false, true])
  test('a refused pick gives the message back once and sends it to no engine' + (writing ? ', also while it is written down' : ''), async t => {
    const o = await opening(t)
    o.pick()
    await o.created()
    await o.f.frame('session:switch-engine')
    const write = writing ? await o.host.hold() : undefined
    o.submit()
    if (write) await write.began()
    else {
      await queued(o)
      await pause(1500)
    }
    // The engine being left has not been given a message meant for the picked one.
    assert.deepEqual(o.f.sent(), [])
    await o.refused()
    const answer = await o.host.wait(r => r.channel === 'session-restarted' && !!r.args[1].engineNotice, 'the refusal')
    write?.end()
    await o.host.wait(r => r.channel === 'workspace:draft:notice', 'the text is back')
    await o.settled(TEXT)
    assert.deepEqual(o.f.sent(), [])
    assert.equal(o.notices().length, 1)
    // The reason is with the message, not over it as well.
    if (!writing) {
      assert.match(o.notices()[0].args[1], /ChatGPT is not available\. Your queued messages are back/)
      assert.equal(answer.args[1].returns, true)
    }
  })

// Live: the first switch of a chat gives it a new conversation too. Between the two the
// page was told of a chat on the engine it had left, with no pick, for up to 0.65 s.
const next = conversationId.replace(/2$/, '9')
const first = { conversationId: next, revision: 1, continues: conversationId }

for (const ends of ['moves', 'is refused'])
  test(`the page names the picked engine until the first switch of the chat ${ends}`, async t => {
    const o = await opening(t)
    const from = o.host.frames.length
    o.pick()
    await o.created()
    await o.f.frame('session:switch-engine')
    if (ends === 'moves') {
      await o.moved(1, first)
      await o.host.wait(r => r.channel === 'tab:list-changed' && r.args[0][0].conversationId === next, 'the moved chat')
    } else {
      await o.refused()
      await o.host.wait(r => r.channel === 'session-restarted' && !!r.args[1].engineNotice, 'the refusal')
      await o.host.invoke('tab:list')
    }
    await pause(500)
    const named: string[] = []
    const say = (name: string) => { if (named.at(-1) !== name) named.push(name) }
    for (const { channel, args } of o.host.frames.slice(from)) {
      if (channel === 'tab:list-changed') say(args[0][0].goesTo?.engine ?? args[0][0].engine)
      if (channel === 'session-restarted' && !args[1].leaving) say(args[1].engine ?? 'claude')
    }
    assert.deepEqual(named.slice(named.indexOf('codex')), ends === 'moves' ? ['codex'] : ['codex', 'claude'])
    const [chat] = await o.host.invoke('tab:list')
    assert.equal(chat.engine, ends === 'moves' ? 'codex' : 'claude')
    assert.equal(chat.goesTo, undefined)
  })

for (const moment of ['before the chat moves', 'when the page hears of the move', 'when the list names the new conversation'])
  test('a message of the first switch goes to the picked engine, once: ' + moment, async t => {
    const o = await opening(t)
    let held = true
    const page = await o.page((channel, data, submit) => {
      const now = moment.startsWith('before') ? channel === 'engine-switch-progress'
        : moment.startsWith('when the page') ? channel === 'session-restarted' && !data.leaving
          : channel === 'tab:list-changed' && o.host.frames.some(r => r.channel === 'tab:list-changed' && r.args[0][0].conversationId === next)
      if (!held || !now) return
      held = false
      submit()
    })
    page.pick()
    await o.created()
    await o.f.frame('session:switch-engine')
    o.progress('finishing')
    await o.host.wait(r => r.channel === 'engine-switch-progress', 'the last step')
    await o.moved(1, first)
    await o.f.wire('one')
    await o.settled('')
    assert.deepEqual(o.f.sent(), ['one'])
    assert.equal(o.notices().length, 0)
  })
