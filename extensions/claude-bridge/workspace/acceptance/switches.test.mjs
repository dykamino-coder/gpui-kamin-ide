import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { switchReady, watchTurnOrder } from './switches.mjs'

test('the first visible answer cannot be repaired by a later echo or reordering', () => {
  const row = (top, textContent = 'nonce', visible = true) => ({
    textContent, getClientRects: () => visible ? [1] : [], getBoundingClientRect: () => ({ top }),
  })
  for (const mode of ['normal', 'same-frame', 'late', 'inverted', 'hidden']) {
    let next, now = 0, user, reply
    const window = {}
    const context = {
      window, performance: { now: () => now },
      requestAnimationFrame: cb => { next = cb; return 1 },
      cancelAnimationFrame: () => { next = undefined },
      document: { querySelectorAll: key => [row(1, 'other'), key.endsWith('user') ? user : reply].filter(Boolean) },
    }
    runInNewContext('(' + watchTurnOrder + ')', context)('nonce')
    const tick = () => { now += 16; const cb = next; next = undefined; cb?.() }
    if (mode === 'normal') user = row(10)
    tick()
    user = mode === 'late' ? undefined : row(mode === 'inverted' ? 40 : 10, 'nonce', mode !== 'hidden')
    reply = row(30)
    tick()
    user = row(10)
    tick()
    const { times } = window.__switchTurn
    assert.equal(times.ordered, ['normal', 'same-frame'].includes(mode), mode)
    assert.equal(times.replyMs, 32)
    if (mode === 'normal') assert.equal(times.userMs, 16)
    assert.equal(next, undefined)
    window.__switchTurn.stop()
    assert.equal(window.__switchTurn, undefined)
  }
})

test('switch timing uses the first matching restart and waits for editable input', async () => {
  const target = { engine: 'codex', model: 'test' }
  let now = 0, notify, stopped = false
  const context = {
    performance: { now: () => now },
    requestAnimationFrame: callback => { now += 16; callback() },
    document: {
      querySelector: () => ({ value: '', disabled: now < 80 }),
      querySelectorAll: () => [],
    },
    window: {
      kaminBridge: { onSessionRestarted(fn) { notify = fn; return () => { stopped = true } } },
      bridgeCmd: {
        state: () => ({ activeTabId: 't', boundTabId: 't', promptReady: true }),
        changeModel() {
          notify('other', target)
          notify('t', { ...target, model: 'old' })
          now = 50
          notify('t', { ...target, engineSwitch: { prepareMs: 4, startMs: 21, deliveryMs: 10, settleMs: 0, finishMs: 10, retireMs: -1,
            nativePrepareMs: 1, nativeReadMs: 2, nativeIndexMs: -1, nativeWriteMs: 5, nativeDispatchMs: 1, nativeAckMs: 4, nativeRecoveryMs: 0, tailMs: NaN, totalMs: 45, contextBytes: 64, privateField: 'omit' } })
          now = 55
          notify('t', target)
        },
      },
    },
  }
  const page = { evaluate: (fn, args) => runInNewContext('(' + fn + ')', context)(args) }
  const result = await switchReady(page, 't', '', target)
  assert.equal(stopped, true)
  assert.equal(result.ms, 87)
  now = 0
  let sends = 0
  context.window.bridgeCmd.state = () => ({
    activeTabId: 't', boundTabId: 't', promptReady: now >= 32, busy: now < 32,
  })
  context.window.bridgeCmd.changeModel = () => {
    assert.equal(now, 32)
    sends++
    notify('t', target)
  }
  const delayed = await switchReady(page, 't', '', target)
  assert.equal(sends, 1)
  assert.equal(delayed.phases.beforeCommandMs, 32)
  assert.equal(delayed.ms, 80)
  context.window.bridgeCmd.state = () => ({ activeTabId: 'other', boundTabId: 'other' })
  await assert.rejects(switchReady(page, 't', '', target))
  assert.equal(sends, 1)
  assert.deepEqual(structuredClone(result.phases), { beforeCommandMs: 0, eventMs: 50, eventToInputMs: 37,
    server: { prepareMs: 4, startMs: 21, deliveryMs: 10, settleMs: 0, finishMs: 10, nativePrepareMs: 1, nativeReadMs: 2, nativeWriteMs: 5, nativeDispatchMs: 1, nativeAckMs: 4, nativeRecoveryMs: 0, totalMs: 45, contextBytes: 64 } })
})
