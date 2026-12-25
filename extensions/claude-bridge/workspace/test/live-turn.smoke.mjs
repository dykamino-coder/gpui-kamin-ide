import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { previewFixture } from './fixtures/preview-fixture.mjs'
import { firstConversation } from './fixtures/host-read.mjs'

test('one stable status through tools, mixed prose and completion', { timeout: 60000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(6000)
  await fixture.openPage(page)
  await page.getByRole('button', { name: 'No folder session', exact: true }).click()
  const { conversationId } = await firstConversation(page, 10000)
  await page.setViewportSize({ width: 360, height: 780 })
  const send = frame => fixture.send(conversationId, { sessionId: conversationId, ...frame })
  const activity = isWorking => send({ type: 'session:activity', hookDriven: true, isWorking, promptReady: !isWorking, rawTitle: 'Working' })
  const status = page.locator('[data-live-turn] [role=status]')
  let ord = 0
  send({ type: 'jsonl:status', status: 'watching', replayComplete: true })
  for (const engine of ['claude', 'codex', 'antigravity']) {
    const entry = (role, content, flags = {}) => {
      const uuid = 'entry-' + ++ord
      send({ type: 'jsonl:entries', entries: [{ type: role, uuid, engine, _ord: ord, ...flags,
        message: { role, content, id: uuid } }] })
    }
    entry('user', 'Inspect ' + engine)
    activity(true)
    await status.waitFor()
    const original = await status.elementHandle()
    const height = await status.evaluate(node => node.parentElement.offsetHeight)
    const check = async label => {
      await status.filter({ hasText: label }).waitFor()
      assert.equal(await status.count(), 1)
      assert.ok(await status.evaluate((node, first) => node === first, original))
      assert.equal(await status.evaluate(node => node.parentElement.offsetHeight), height)
      assert.equal(await page.locator('.chat-panel .fa-spin').count(), 0)
    }
    const thought = { type: 'thinking', thinking: 'Reading ' + engine }
    const tool = { type: 'tool_use', name: 'Read', id: 'read-' + engine, input: { file_path: 'source.ts' } }
    entry('assistant', [thought], { __streaming: true, __streamingActiveBlock: 0 })
    await check('Thinking')
    entry('assistant', [tool], { __streaming: true, __streamingActiveBlock: 0 })
    await check('Preparing arguments')
    entry('assistant', [tool])
    await check('Calling Read')
    entry('user', [{ type: 'tool_result', tool_use_id: tool.id, content: 'ok' }])
    await check('Working')
    const text = 'Update for ' + engine
    entry('assistant', [thought, { type: 'text', text }], { __streaming: true, __streamingActiveBlock: 1 })
    await check('Writing')
    await page.getByText(text, { exact: true }).waitFor()
    activity(false)
    await status.waitFor({ state: 'detached' })
    await original.dispose()
    t.diagnostic(engine + ' · ' + height + 'px')
  }
})

test('keeps Claude summaries visible once between tools in the current and restored conversation', { timeout: 25000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(6000)
  await fixture.openPage(page)
  await page.getByRole('button', { name: 'No folder session', exact: true }).click()
  const { conversationId } = await firstConversation(page, 10000)
  const send = frame => fixture.send(conversationId, { sessionId: conversationId, ...frame })
  send({ type: 'jsonl:status', status: 'watching', replayComplete: true })
  await page.setViewportSize({ width: 440, height: 800 })
  const started = Date.now() - 30000
  const entries = []
  function add(role, content, id, flags = {}) {
    const index = entries.length
    const entry = { type: role, uuid: 'item-' + index, parentUuid: index ? 'item-' + (index - 1) : null,
      timestamp: new Date(started + index * 1000).toISOString(), _pos: index * 512, engine: 'claude',
      message: { role, content, id, stop_reason: role === 'assistant' ? 'tool_use' : null }, ...flags }
    entries.push(entry)
    send({ type: 'jsonl:entries', entries: [entry] })
  }
  add('user', 'Check the changes')
  send({ type: 'session:activity', hookDriven: true, isWorking: true, rawTitle: 'Working' })
  const labels = []
  for (const [i, kind] of ['summarized', 'summarized', 'summarized', 'summarized', 'text', 'summarized', 'text', 'text'].entries()) {
    const id = 'answer-' + i
    const label = 'Progress update ' + (i + 1)
    labels.push(label)
    if (kind === 'text') add('assistant', [{ type: 'text', text: label }], id)
    else {
      // What the model reasoned stays in the folded steps; the server marks the note.
      add('assistant', [{ type: 'thinking', thinking: 'Reasoning before ' + label }], id, { thinkingDisplay: kind })
      add('assistant', [{ type: 'thinking', thinking: label, narration: true }], id, { thinkingDisplay: kind })
    }
    add('assistant', [{ type: 'tool_use', name: 'Read', id, input: { file_path: id + '.md' } }], id)
    add('user', [{ type: 'tool_result', tool_use_id: id, content: 'ok' }])
  }
  const verify = async () => {
    const host = page.locator('.chat-panel').first()
    // A note shares its message with the reasoning before it: its row is a part of that message.
    const said = '.chat-panel :is([data-row-key^="item-"], [data-row-key^="answer-"])'
    const rows = page.locator(said)
    await page.waitForFunction(selector => document.querySelectorAll(selector).length >= 9, said)
    assert.equal(await rows.count(), labels.length + 1)
    // Reader input releases auto-follow. Offscreen rows use content-visibility:
    // inspect each label after it enters the viewport, not the full innerText.
    await host.hover()
    await page.mouse.wheel(0, -10000)
    await page.waitForFunction(() => document.querySelector('.chat-panel').scrollTop < 2)
    for (let i = 0; i < labels.length; i++) {
      const row = rows.nth(i + 1)
      await row.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
      const label = row.getByText(labels[i], { exact: true })
      await label.waitFor()
      assert.ok(await label.evaluate(el => {
        const box = el.getBoundingClientRect()
        const host = el.closest('.chat-panel').getBoundingClientRect()
        return box.top >= host.top && box.bottom <= host.bottom && box.height > 0
      }))
      assert.deepEqual((await row.textContent()).match(/Progress update [1-8]/g), [labels[i]])
    }
  }
  await verify()
  assert.equal(await page.getByText('Reasoning before').count(), 0)
  send({ type: 'session:activity', hookDriven: true, isWorking: false, rawTitle: '' })
  send({ type: 'jsonl:entries', replay: true, entries })
  send({ type: 'jsonl:status', status: 'watching', replayComplete: true })
  await page.locator('[data-live-turn]').waitFor({ state: 'hidden' })
  await verify()
})

test('a Claude retry releases the live line on new output, waiting and the next turn', { timeout: 30000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  await fixture.openPage(page)
  await page.getByRole('button', { name: 'No folder session', exact: true }).click()
  const { conversationId } = await firstConversation(page, 10000)
  const send = frame => fixture.send(conversationId, { sessionId: conversationId, ...frame })
  await page.setViewportSize({ width: 360, height: 780 })
  const activity = (isWorking, waiting = false) =>
    send({ type: 'session:activity', hookDriven: true, isWorking, promptReady: !isWorking, waiting, rawTitle: 'Bash echo SHOULD_NOT_LEAK' })
  const busy = () => send({ type: 'streaming:status', code: 429, retryAfterMs: 60000 })
  const line = page.locator('[data-live-turn] [role=status]')
  send({ type: 'jsonl:status', status: 'watching', replayComplete: true })
  // A row of the journal has a position: without one, a row that arrives after
  // the answer has started is placed below that answer.
  send({ type: 'jsonl:entries', entries: [{ type: 'user', uuid: 'q1', _ord: 1, message: { role: 'user', content: 'Check progress' } }] })
  activity(true)
  await line.filter({ hasText: 'Working' }).waitFor()
  const original = await line.elementHandle()
  const check = async label => {
    await line.filter({ hasText: label }).waitFor()
    assert.equal(await line.count(), 1)
    assert.ok(await line.evaluate((el, first) => el === first, original))
    assert.doesNotMatch(await line.textContent(), /SHOULD_NOT_LEAK/)
  }
  busy()
  await check('Rate limited')
  send({ type: 'streaming:entry', entry: { type: 'assistant', uuid: 'stream-a', __streaming: true,
    message: { id: 'a', role: 'assistant', content: [{ type: 'text', text: 'Progress' }] } } })
  await check('Writing')
  busy()
  await check('Rate limited')
  send({ type: 'streaming:delta', msgId: 'a', blockIdx: 0, kind: 'text', appendText: ' resumed' })
  await check('Writing')
  await page.getByText('Progress resumed', { exact: true }).waitFor()
  busy()
  await check('Rate limited')
  activity(true, true)
  await check('Waiting for your response')
  activity(true)
  await check('Writing')
  busy()
  await check('Rate limited')
  activity(false)
  await line.waitFor({ state: 'detached' })
  await original.dispose()
  // The journal closes the live answer before the next question.
  send({ type: 'jsonl:entries', entries: [
    { type: 'assistant', uuid: 'a1', _ord: 2, message: { id: 'a', role: 'assistant', content: [{ type: 'text', text: 'Progress resumed' }] } },
    { type: 'user', uuid: 'q2', _ord: 3, message: { role: 'user', content: 'Next turn' } },
  ] })
  activity(true)
  await line.filter({ hasText: 'Working' }).waitFor()
  assert.doesNotMatch(await line.textContent(), /retrying|SHOULD_NOT_LEAK/)
  activity(false)
  await line.waitFor({ state: 'detached' })
})

test('a dropped compact completion cannot cover the reconnected chat', { timeout: 30000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(6000)
  await fixture.openPage(page)
  await page.getByRole('button', { name: 'No folder session', exact: true }).click()
  const { id, conversationId } = await firstConversation(page, 10000)
  const send = frame => fixture.send(conversationId, { sessionId: conversationId, ...frame })
  const marker = running => send({ type: 'streaming:entry', entry: {
    type: 'assistant', uuid: 'stream:c', __compaction: true, __streaming: running,
    message: { id: 'c', role: 'assistant', content: [] },
  } })
  const status = p => p.locator('.chat-panel [role=status]').filter({ hasText: 'Compacting conversation' })
  marker(true)
  await status(page).waitFor()
  const start = fixture.receivedFrames().length
  await page.evaluate(id => window.kaminBridge.disconnectTab(id), id)
  await fixture.wait((frame, i) => i >= start && frame.type === 'session:end' && frame.handoff)
  send({ type: 'session:handoff', transferable: [] })
  await page.waitForFunction(async () => (await window.kaminBridge.getConnectionState()).status === 'disconnected')
  await status(page).waitFor({ state: 'detached' })
  await page.evaluate(id => window.kaminBridge.reconnectTab(id), id)
  await fixture.wait((frame, i) => i >= start && frame.type === 'session:resume' && frame.conversationId === conversationId)
  await page.waitForFunction(async cid => (await window.kaminBridge.getConnectionState()).sessionId === cid, conversationId)
  const peer = await browser.newPage()
  peer.setDefaultTimeout(6000)
  await fixture.openPage(peer)
  await firstConversation(peer, 6000)
  send({ type: 'session:activity', hookDriven: true, isWorking: true, promptReady: false })
  for (const p of [page, peer]) {
    await p.locator('[data-live-turn]').waitFor()
    assert.equal(await status(p).count(), 0)
  }
  marker(true)
  for (const p of [page, peer]) await status(p).waitFor()
  marker(false)
  for (const p of [page, peer]) await status(p).waitFor({ state: 'detached' })
})
