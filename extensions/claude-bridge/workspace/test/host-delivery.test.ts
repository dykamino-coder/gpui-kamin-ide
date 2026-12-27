import assert from 'node:assert/strict'
import { test } from 'node:test'
import { conversationId, fixture, original, tab } from './fixtures/delivery.js'

test('kill after the first journal write, then restart twice offline and deliver in order', async t => {
  const f = await fixture(t)
  const a = await f.start()
  const saved = await a.pause('ledger')
  a.message('one')
  await saved()
  await a.kill()
  const b = await f.start()
  await b.receipt('one', 'queued')
  b.send('submission-action', tab, 'one', 'steer')
  b.message('two')
  await b.receipt('two', 'queued')
  await b.kill()
  const c = await f.start()
  assert.equal(c.conversation, conversationId)
  await c.connect()
  await f.wire('two')
  assert.deepEqual((await f.wire('one')).submissionContext.original, original)
  assert.equal((await f.control()).id, 'one')
  assert.deepEqual(f.sent(), ['one', 'two'])
})

for (const changed of [false, true]) test('kill after attempt barrier, window ' + (changed ? 'lost' : 'retained'), async t => {
  const f = await fixture(t)
  const a = await f.start()
  await a.connect()
  const saved = await a.pause('ledger', 2)
  a.message('one')
  await saved()
  await a.kill()
  assert.deepEqual(f.sent(), [])
  const b = await f.start()
  await b.connect([], changed ? 'replacement' : 'generation')
  if (changed) {
    await b.receipt('one', 'uncertain')
    assert.deepEqual(await b.invoke('submission:draft', tab, 'one'), original)
  }
  b.message('two')
  await f.wire('two')
  assert.deepEqual(f.sent(), changed ? ['two'] : ['one', 'two'])
})

for (const checkpoint of ['socket', 'receipt', 'committed']) test('kill after ' + checkpoint + ' never repeats an accepted id', async t => {
  const f = await fixture(t)
  const a = await f.start()
  await a.connect()
  a.message('one')
  await f.wire('one')
  if (checkpoint !== 'socket') {
    const saved = checkpoint === 'committed' && await a.pause('ledger')
    a.reply({ id: 'one', state: 'read', committed: true })
    await a.receipt('one', 'read')
    if (saved) await saved()
  }
  await a.kill()
  const b = await f.start()
  await b.connect(['one'])
  b.reply({ id: 'one', state: 'read', committed: true, snapshot: true })
  await b.receipt('one', 'read')
  b.message('one')
  b.message('two')
  await f.wire('two')
  assert.deepEqual(f.sent(), ['one', 'two'])
})

for (const action of ['cancel', 'escape']) test('restore before reconnect: ' + action, async t => {
  const f = await fixture(t)
  const a = await f.start()
  a.message('one')
  await a.receipt('one', 'queued')
  await a.kill()
  let b = await f.start()
  {
    const saved = await b.pause('draft')
    if (action === 'cancel') b.send('submission-action', tab, 'one', 'cancel')
    else b.send('session:escape', tab, [])
    await saved()
    await b.kill()
    b = await f.start()
  }
  await b.connect()
  b.message('two')
  await f.wire('two')
  assert.deepEqual(f.sent(), ['two'])
  assert.deepEqual((await b.invoke('workspace:draft:get', tab)).value, original)
})

for (const closed of ['live', 'before restart', 'conversation replaced']) test('rescue the draft of a chat closed ' + closed, async t => {
  const f = await fixture(t)
  let host = await f.start()
  host.message('one')
  await host.receipt('one', 'queued')
  if (closed === 'live') {
    host.send('tab:close', tab)
    await host.wait(frame => frame.channel === 'workspace:draft:state' && frame.args[1].value?.text === original.text, 'rescue')
  } else {
    await host.kill()
    if (closed === 'conversation replaced') await f.replace()
    else await f.remove()
    host = await f.start()
    if (closed === 'conversation replaced') {
      assert.equal(await host.invoke('submission:draft', tab, 'one'), null)
      assert.notEqual((await host.invoke('workspace:draft:get', tab)).value.text, original.text)
    }
  }
  const tabs = await host.invoke('tab:list')
  const rescued = tabs.find((row: any) => row.id !== 'other' && row.id !== tab && !row.conversationId)
  assert.ok(rescued)
  assert.deepEqual([rescued.engine, rescued.model, rescued.effort], ['claude', 'claude-haiku-5-5', 'low'])
  // Membership is visible before the journal and draft writes complete.
  // As in connectWorkspaceDrafts, accept the initial read or the later event.
  const initial = await host.invoke('workspace:draft:get', rescued.id)
  if (!initial.revision) await host.wait(frame =>
    frame.channel === 'workspace:draft:state' && frame.args[0] === rescued.id && frame.args[1].revision > 0, 'returned draft')
  assert.deepEqual((await host.invoke('workspace:draft:get', rescued.id)).value, original)
  assert.deepEqual(f.sent(), [])
})

for (const window of ['generation', 'after-eviction']) test('reattach after host recovery: ' + window, async t => {
  const f = await fixture(t)
  const offline = await f.start()
  offline.message('one')
  await offline.receipt('one', 'queued')
  await offline.kill()
  const a = await f.start()
  await a.connect()
  const first = await f.wire('one')
  // If other clients evicted this ID, an empty inventory cannot authorize another send.
  first.peer.terminate()
  const r = await f.reconnect(first.peer)
  assert.equal(r.conversationId, conversationId)
  r.peer.send(JSON.stringify({ type: 'session:created', sessionId: 'session', reattached: true }))
  for (const snapshot of [{ capable: true }, { known: ['inventory-barrier'] }]) {
    r.peer.send(JSON.stringify({ type: 'session:submission', sessionId: 'session', id: '', receiptWindow: window, ...snapshot }))
  }
  await a.reattached()
  a.message('two')
  await f.wire('two')
  assert.deepEqual(f.sent(), window === 'generation' ? ['one', 'one', 'two'] : ['one', 'two'])
})

for (const mode of ['same chat reopened', 'foreign chat', 'live close']) test('outcome unknown: '+mode, async t => {
  const f = await fixture(t)
  const a = await f.start()
  a.message('one')
  await a.receipt('one','queued')
  await a.connect()
  await f.wire('one')
  await a.kill()
  if (mode === 'same chat reopened') await f.remove()
  if (mode === 'foreign chat') await f.replace()
  const b = await f.start()
  assert.deepEqual(f.sent(), ['one'])
  if (mode === 'foreign chat') {
    assert.notEqual(b.conversation, conversationId)
    assert.equal(await b.invoke('submission:draft', tab, 'one'), null, 'a different chat must not get the original draft')
    return
  }
  if (mode === 'live close') {
    await b.connect([], 'changed-window')
    await b.receipt('one','uncertain')
    assert.deepEqual(await b.invoke('submission:draft', tab,'one'),original)
    b.send('tab:close',tab)
    await b.wait(frame=>frame.channel==='tab:closed' && frame.args[0]===tab, 'closed')
  }
  const where = mode === 'live close' ? await b.invoke('session:resume',{conversationId,cwd:f.root}) : 'other'
  b.send('pty-submit-text',where,'barrier','barrier')
  await b.receipt('barrier','queued')
  const saved = f.ledger().map((h:any)=>h.receipt.id)
  const kept = await b.invoke('submission:draft',where,'one')
  assert.deepEqual({saved,kept}, {saved:['one','barrier'],kept:original},'unconfirmed message must remain recoverable')
})
