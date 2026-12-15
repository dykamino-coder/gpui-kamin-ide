import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { effortBlocker, effortCycle, measureEffort, verifyEffort } from './effort.mjs'

test('effort timing waits for the first editable frame after the matching event', async () => {
  let now = 0, listener, frame, stopped = false, cleared = false
  const next = { model: 'm', effort: 'high' }
  const input = { readOnly: true, getClientRects: () => [1] }
  const state = { activeTabId: 't', boundTabId: 't', connectionStatus: 'connected', promptReady: true }
  const measure = runInNewContext('(' + measureEffort + ')', {
    performance: { now: () => now },
    setTimeout: () => 1, clearTimeout: () => { cleared = true },
    requestAnimationFrame: cb => { frame = cb; return 1 }, cancelAnimationFrame: () => { frame = undefined },
    document: { querySelector: () => input },
    window: { bridgeCmd: { state: () => state }, kaminBridge: {
      onSessionRestarted: cb => { listener = cb; return () => { stopped = true } },
      changeEffort: () => {},
    } },
  })
  const timing = measure({ id: 't', next })
  listener('other', next)
  listener('t', { ...next, effort: 'low' })
  assert.equal(frame, undefined)
  now = 10; listener('t', next)
  now = 16; frame()
  input.readOnly = false; state.queued = 1
  now = 32; listener('t', next); frame()
  state.queued = 0
  now = 48; frame()
  assert.deepEqual({ ...await timing }, { eventMs: 10, readyMs: 48 })
  assert.ok(stopped && cleared && !frame)
})

test('variant stability time stays separate from replay and a late duplicate fails', async () => {
  const target = { engine: 'antigravity', model: 'neon-high' }
  const tab = { ...target, id: 't', effort: 'high' }
  const reply = { ...target, ids: ['a', 'b'], users: 1, answers: 1, done: true, duplicateIds: 0, unresolved: 0 }
  let reads = 0, waits = 0, duplicate = false
  const page = { async evaluate(fn, arg) {
    if (fn === measureEffort) {
      Object.assign(tab, arg.next)
      return { eventMs: 1, readyMs: 2 }
    }
    if (arg?.method === 'listTabs') return [tab]
    if (arg?.target) return { reasoningEfforts: ['low', 'high'], efforts: { low: 'neon-low', high: 'neon-high' } }
    if (arg === 't') return { bound: true, promptReady: true, connectionStatus: 'connected' }
    if (typeof arg === 'number') { waits++; return true }
    assert.deepEqual(arg, { nonce: 'marker', expectedProof: undefined })
    reads++
    return { ...reply, answers: duplicate && reads === 2 ? 2 : 1 }
  } }
  const metrics = {}
  const run = () => verifyEffort(page, 't', target, 'marker', reply, metrics)
  assert.ok(await run())
  assert.equal(waits, 2)
  assert.equal(reads, 4)
  for (const sample of metrics.effortSwitchMs) assert.ok(sample.stableVerifiedMs >= sample.replayMs)
  reads = 0
  duplicate = true
  await assert.rejects(run, { code: 'EFFORT_DUPLICATE' })
})

test('effort checks distinguish a stale host selection from an unavailable prompt', () => {
  const target = { engine: 'antigravity', model: 'neon-high', effort: 'high' }
  const ready = { bound: true, promptReady: true, connectionStatus: 'connected' }
  assert.equal(effortBlocker(target, target, ready), undefined)
  assert.equal(effortBlocker(undefined, target, ready), 'EFFORT_ENGINE')
  assert.equal(effortBlocker({ ...target, model: 'neon-low' }, target, ready), 'EFFORT_MODEL')
  assert.equal(effortBlocker({ ...target, effort: 'low' }, target, ready), 'EFFORT_LEVEL')
  for (const [code, change] of [
    ['TAB', { bound: false }],
    ['CONNECTION', { connectionStatus: 'disconnected', promptReady: false }],
    ['CONNECTION', { connectionStatus: 'connecting', settling: true }],
    ['REPLAY', { settling: true }], ['QUEUE', { queued: 1 }],
    ['WORKING', { working: true }], ['PROMPT', { promptReady: false }], ['BUSY', { busy: true }],
  ]) assert.equal(effortBlocker(target, target, { ...ready, busy: true, ...change }), 'EFFORT_' + code)
})


test('effort round trip keeps a fixed model or selects its advertised variants', () => {
  const entry = { reasoningEfforts: ['low', 'high', 'xhigh'] }
  const tab = { model: 'm', effort: 'xhigh' }
  assert.deepEqual(effortCycle(entry, tab), [{ model: 'm', effort: 'low' }, tab])
  const variants = { ...entry, efforts: { low: 'light', high: 'full' } }
  const low = { model: 'light', effort: 'low' }
  assert.deepEqual(effortCycle(variants, low), [{ model: 'full', effort: 'high' }, low])
  assert.deepEqual(effortCycle(variants, tab), [])
  assert.deepEqual(effortCycle(variants, { ...low, model: 'other' }), [])
  assert.deepEqual(effortCycle({ reasoningEfforts: ['low'] }, low), [])
  assert.deepEqual(effortCycle(entry, { model: 'auto' }), [])
})
