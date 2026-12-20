import assert from 'node:assert/strict'
import { test } from 'node:test'
import { transcript, complete, used, turn, selectKnownTab } from './browser.mjs'
import { verifyDelivery } from './delivery.mjs'
import { selection, switchSelection, verifyReply } from './engine.mjs'

test('switching requires two distinct explicit engines and a live run', () => {
  const primary = selection('codex', 'gpt')
  assert.equal(switchSelection(primary), undefined)
  assert.throws(() => switchSelection(primary, 'codex', 'another'), { code: 'SWITCH_PRIMARY_INVALID' })
  assert.throws(() => switchSelection(undefined, 'claude', 'opus'), { code: 'SWITCH_PRIMARY_INVALID' })
  assert.throws(() => switchSelection(primary, 'claude', 'opus', 'credentials'), { code: 'SWITCH_LIVE_ONLY' })
  assert.throws(() => switchSelection(primary, 'antigravity'), { code: 'MODEL_INVALID' })
  assert.deepEqual(switchSelection(primary, 'antigravity', 'gemini'), { engine: 'antigravity', model: 'gemini' })
})

test('engine selection is explicit, paired and live only', () => {
  assert.equal(selection(), undefined)
  assert.throws(() => selection('codex'), { code: 'MODEL_INVALID' })
  assert.throws(() => selection(undefined, 'opus'), { code: 'ENGINE_INVALID' })
  assert.throws(() => selection('other', 'opus'), { code: 'ENGINE_INVALID' })
  assert.throws(() => selection('claude', '--help'), { code: 'MODEL_INVALID' })
  assert.throws(() => selection('claude', 'opus', 'fixture'), { code: 'ENGINE_LIVE_ONLY' })
})

test('answers must come from the requested engine and projected model', () => {
  const target = selection('codex', 'gpt-6.3-astra')
  verifyReply(target, target)
  assert.throws(() => verifyReply({}, target), { code: 'REPLY_ENGINE_MISMATCH' })
  assert.throws(() => verifyReply({ ...target, engine: 'antigravity' }, target), { code: 'REPLY_ENGINE_MISMATCH' })
  assert.throws(() => verifyReply({ ...target, model: 'other' }, target), { code: 'REPLY_MODEL_MISMATCH' })
})

test('Claude aliases require evidence from the selected family and explicit versions stay exact', () => {
  const opus = selection('claude', 'opus')
  verifyReply({ model: 'claude-opus-5-5' }, opus)
  verifyReply({ engine: 'claude', model: 'opus' }, opus)
  for (const model of [undefined, '', 'claude-sonnet-5-5', 'claude-opus-fake', 'other-opus-5-5']) {
    assert.throws(() => verifyReply({ model }, opus), { code: 'REPLY_MODEL_MISMATCH' })
  }
  const pinned = selection('claude', 'claude-opus-5-5')
  verifyReply({ model: pinned.model }, pinned)
  assert.throws(() => verifyReply({ model: 'claude-opus-5' }, pinned), { code: 'REPLY_MODEL_MISMATCH' })
})

const user = (uuid, content) => ({ uuid, type: 'user', message: { content } })
const reply = (uuid, content, engine = 'codex') => ({ uuid, type: 'assistant', engine, message: { content, model: 'test-model' } })
async function snapshot(entries, proof) {
  const page = { evaluate(fn, arg) {
    globalThis.window = { bridgeCmd: { state: () => ({ activeTabId: 'tab', boundTabId: 'tab' }) },
      __jsonlEntries: { tab: entries } }
    try { return fn(arg) } finally { delete globalThis.window }
  } }
  return transcript(page, 'acceptance-abc', proof)
}

test('selecting a restored tab waits for its local registration and never substitutes the active tab', async () => {
  const tabs = [{ id: 'old' }]
  const selected = []
  globalThis.window = { bridgeCmd: { tabs: () => tabs, switchTab: id => selected.push(id) } }
  const page = {
    evaluate: (fn, id) => fn(id),
    waitForFunction(fn, id) {
      if (fn(id)) throw new Error('wrong tab matched')
      if (id === 'missing') throw new Error('unavailable')
      tabs.push({ id })
      assert.equal(fn(id), true)
    },
  }
  try {
    await assert.rejects(selectKnownTab(page, 'missing'), { code: 'TAB_NOT_REGISTERED' })
    assert.deepEqual(selected, [])
    await selectKnownTab(page, 'restored')
    assert.deepEqual(selected, ['restored'])
  } finally { delete globalThis.window }
})

test('an explicit rejection ends the matching turn without waiting for a transcript timeout', async () => {
  let notify, stopped = 0
  globalThis.window = {
    kaminBridge: { onSubmission(listener) { notify = listener; return () => stopped++ } },
    bridgeCmd: {
      state: () => ({ activeTabId: 'a' }),
      send(prompt) {
        notify('a', { id: 'mine', state: 'queued', preview: prompt })
        notify('b', { id: 'mine', rejected: true })
        notify('a', { id: 'other', rejected: true })
        assert.equal(window.__acceptanceTurn.rejected, false)
        notify('a', { id: 'mine', rejected: true })
        return 'a'
      },
    },
  }
  const page = {
    async evaluate(fn, arg) { return fn(arg) },
    async waitForFunction(fn, arg) { assert.equal(fn(arg), true) },
  }
  try {
    await assert.rejects(turn(page, 'Reply acceptance-abc:ok'), { code: 'TURN_SUBMISSION_REFUSED' })
    assert.equal(stopped, 1)
    assert.equal(window.__acceptanceTurn, undefined)
  } finally { delete globalThis.window }
})

test('two-page delivery rejects duplicates and differently ordered histories', async () => {
  const entries = [user('a', 'acceptance-abc'), reply('b', 'acceptance-abc:ok')]
  const single = await snapshot(entries)
  verifyDelivery(single, single, [])
  assert.throws(() => verifyDelivery(single, { ...single, ids: ['b', 'a'] }, []), { code: 'DELIVERY_ORDER' })
  const repeated = await snapshot([...entries, reply('extra', 'acceptance-abc:ok')])
  assert.throws(() => verifyDelivery(repeated, repeated, []), { code: 'DELIVERY_REPLY_COUNT' })
  const duplicate = await snapshot([...entries, user('c', 'acceptance-abc')])
  assert.throws(() => verifyDelivery(duplicate, single, []), { code: 'DELIVERY_FIRST' })
})

test('an earlier tool cannot satisfy a later request, even when its result mentions the marker', async () => {
  const state = await snapshot([
    user('one', 'previous'), reply('call', [{ type: 'tool_use', name: 'Read', id: 'r' }]),
    user('result', [{ type: 'tool_result', tool_use_id: 'r', content: 'acceptance-abc' }]),
    user('two', 'acceptance-abc'), reply('answer', 'acceptance-abc:ok'),
  ])
  complete(state, { baseline: ['one', 'call', 'result'] })
  assert.throws(() => used(state, 'Read'), { code: 'TOOL_READ' })
})

test('Antigravity metadata between a request and reply preserves the real turn', async () => {
  const system = { ...user('meta', [{ type: 'text', text: '<SYSTEM_MESSAGE>session</SYSTEM_MESSAGE>' }]), isMeta: true }
  const answer = reply('answer', 'acceptance-abc:ok', 'antigravity')
  const t = await snapshot([user('request', 'acceptance-abc'), system, answer])
  complete(t, { baseline: ['meta'], target: { engine: 'antigravity', model: 'test-model' } })
  const fake = await snapshot([{ ...system, message: { content: 'acceptance-abc' } }, answer])
  assert.throws(() => complete(fake), { code: 'TRANSCRIPT_USER_COUNT' })
})

test('quota evidence belongs only to the failed turn and contains no raw API text', async () => {
  const request = user('a', 'acceptance-abc')
  const quota = { ...reply('b', 'private acceptance-abc:ok'), isApiErrorMessage: true, error: 'rate_limit' }
  const state = await snapshot([request, quota])
  assert.equal(JSON.stringify(state).includes('private'), false)
  assert.throws(() => complete(state), { code: 'ENGINE_RATE_LIMIT' })
  const api = await snapshot([request, { ...quota, error: 'other' }])
  assert.throws(() => complete(api), { code: 'ENGINE_API_ERROR' })
  const later = await snapshot([request, user('new', 'other'), quota])
  assert.throws(() => complete(later), { code: 'TRANSCRIPT_REPLY' })
  complete(await snapshot([request, quota, reply('c', 'acceptance-abc:ok')]))
})

test('exact proof is checked only on the unique main answer, with no prose in diagnostics', async () => {
  const request = user('a', 'acceptance-abc')
  const answer = reply('b', 'hidden-value acceptance-abc:ok')
  const verify = async (...rows) => {
    const result = await snapshot([request, ...rows], 'hidden-value')
    assert.equal(JSON.stringify(result).includes('hidden-value'), false)
    return result.proof
  }
  assert.equal(await verify(answer), 'exact')
  assert.equal(await verify(reply('c', answer.message.content + '.')), 'format')
  assert.equal(await verify(reply('c', 'other acceptance-abc:ok')), 'wrong')
  assert.equal(await verify({ ...answer, agentId: 'child' }), undefined)
  assert.equal(await verify({ ...answer, isSidechain: true }), undefined)
  assert.equal(await verify(answer, answer), undefined)
  assert.equal(await verify(user('other', 'another turn'), answer), undefined)
})

test('a later reply cannot complete an earlier turn', async () => {
  const state = await snapshot([user('a', 'acceptance-abc'), user('b', 'other'), reply('c', 'acceptance-abc:ok')])
  assert.throws(() => complete(state), { code: 'TRANSCRIPT_REPLY' })
})

test('the answering engine comes from the matching assistant entry', async () => {
  const state = await snapshot([user('a', 'acceptance-abc'),
    reply('b', [{ type: 'tool_use', name: 'Read', id: 'r' }], 'antigravity'),
    user('c', [{ type: 'tool_result', tool_use_id: 'r', content: 'x' }]),
    reply('d', 'acceptance-abc:ok', 'antigravity'), user('e', 'later'), reply('f', 'later')])
  complete(state)
  used(state, 'Read')
  assert.equal(state.engine, 'antigravity')
  assert.equal(state.model, 'test-model')
})
