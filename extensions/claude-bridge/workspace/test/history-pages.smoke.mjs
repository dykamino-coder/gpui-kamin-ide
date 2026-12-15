import './linux-browser-only.mjs'
import { firstConversation } from './fixtures/host-read.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { previewFixture } from './fixtures/preview-fixture.mjs'
import { fixtureEvidence, writeFixture } from '../acceptance/fixture-evidence.mjs'

test('compact history isolates the first archive from live pages sharing the same cursor', { timeout: 30000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  const evidence = fixtureEvidence('history-pages', {
    index: {
      ids: ['api:requestBoundaries', 'send:jsonl:boundaries', 'api:onBoundaries', 'event:jsonl:boundaries-result'],
      assertion: 'The cached compact index repeats with the original tab, timestamps and counts on request.',
    },
    archive: {
      ids: ['api:loadSegment', 'send:jsonl:load-segment', 'api:onSegmentPage', 'event:jsonl:segment-page'],
      assertion: 'Clicking the first archive requests its range and displays the matching page only once.',
    },
    older: {
      ids: ['api:loadOlderPage', 'send:jsonl:load-older', 'api:onOlderPage', 'event:jsonl:older-page'],
      assertion: 'Concurrent live and archived reads preserve both boundaries at an identical cursor, including reordered replies.',
    },
    stream: {
      ids: ['api:onStreamingEntry', 'event:streaming-entry', 'api:onStreamingDelta', 'event:streaming-delta',
        'api:onStreamingStatus', 'event:streaming-status'],
      assertion: 'Two streamed answers survive archive navigation. Only the live session delivers text and retry status.',
    },
    replay: {
      ids: ['api:requestJsonlReplay', 'route:jsonl:request-replay', 'send:jsonl:request-replay'],
      assertion: 'Returning to Current replays the original live row to the requesting view.',
    },
  })
  await fixture.openPage(page)
  await page.getByRole('button', { name: 'No folder session', exact: true }).click()
  await firstConversation(page, 5000)
  const tab = await page.evaluate(async () => {
    const api = window.kaminBridge
    const e = window.historyEvents = { index: [], pages: [], older: [], live: [] }
    e.stream = []
    api.onStreamingEntry((id, entry) => e.stream.push([id, entry.message.id]))
    api.onStreamingDelta((id, delta) => e.stream.push([id, delta.msgId, delta.appendText]))
    api.onStreamingStatus((id, info) => e.stream.push([id, info.code, info.retryAfterMs]))
    api.onBoundaries((id, index) => e.index.push([id, index]))
    api.onSegmentPage((id, p) => e.pages.push([id, p.records[0]?.uuid]))
    api.onOlderPage((id, p) => e.older.push([id, p.beforePos, p.fromTs, p.toTs, p.records[0]?.uuid]))
    api.onJsonlEntries((id, rows) => { if (rows.some(r => r.uuid === 'live')) e.live.push(id) })
    return (await api.listTabs())[0]
  })
  await fixture.waitForPeer(tab.conversationId)
  const send = frame => fixture.send(tab.conversationId, frame)
  const ts = '2026-12-03T00:00:00Z'
  const index = { boundaries: [{ ts }], counts: [2, 1] }
  const row = uuid => ({ type: 'user', uuid, _pos: 0, timestamp: uuid === 'live' ? '2026-12-04T00:00:00Z' : '2026-12-01T00:00:00Z',
    message: { role: 'user', content: 'history-' + uuid } })
  const reply = (toTs, uuid, cursor = {}) => send({ type: 'jsonl:segment-response', fromTs: '', toTs,
    records: [row(uuid)], nextPos: 0, ...cursor })
  const text = id => page.getByText('history-' + id, { exact: true })
  await evidence.prove('index', async () => {
    send({ type: 'jsonl:status', status: 'watching', replayComplete: true, segmentIndex: index })
    send({ type: 'jsonl:entries', entries: [row('live')] })
    await text('live').waitFor()
    await page.waitForFunction(() => window.historyEvents.index.length > 0)
    await page.evaluate(id => { window.historyEvents.index = []; window.kaminBridge.requestBoundaries(id) }, tab.id)
    await page.waitForFunction(() => window.historyEvents.index.length > 0)
    assert.deepEqual(await page.evaluate(() => window.historyEvents.index[0]), [tab.id, index])
  })
  await evidence.prove('archive', async () => {
    await page.locator('.conv-seg-strip [data-seg-key="seg0"]').click()
    const req = await fixture.wait(f => f.type === 'jsonl:segment-request' && f.beforePos === undefined)
    assert.deepEqual([req.paged, req.fromTs, req.toTs], [true, '', ts])
    reply('2026-12-02T00:00:00Z', 'wrong')
    reply(ts, 'archive')
    await text('archive').waitFor()
    reply(ts, 'duplicate')
    await page.waitForFunction(() => window.historyEvents.pages.length === 3)
    assert.deepEqual(await page.evaluate(() => window.historyEvents.pages), ['wrong', 'archive', 'duplicate'].map(id => [tab.id, id]))
  })
  await evidence.prove('older', async () => {
    await page.evaluate(({ id, ts }) => {
      window.kaminBridge.loadOlderPage(id, 200, 10, { fromTs: '', toTs: ts })
      window.kaminBridge.loadOlderPage(id, 200, 10)
    }, { id: tab.id, ts })
    for (const end of ['', ts]) {
      const req = await fixture.wait(f => f.type === 'jsonl:segment-request' && f.beforePos === 200 && f.toTs === end)
      assert.deepEqual([req.paged, req.fromTs], [true, ''])
      reply(end, end ? 'first' : 'second', { beforePos: 200 })
    }
    await page.waitForFunction(() => window.historyEvents.older.length === 2)
    assert.deepEqual(await page.evaluate(() => window.historyEvents.older),
      [[tab.id, 200, '', '', 'second'], [tab.id, 200, '', ts, 'first']])
    await text('archive').waitFor()
    assert.equal(await text('duplicate').count(), 0)
  })
  await evidence.prove('stream', async () => {
    const active = frame => send({ sessionId: tab.conversationId, ...frame })
    for (const id of ['alpha', 'beta']) {
      active({ type: 'streaming:entry', entry: { type: 'assistant', uuid: 'stream-' + id, __streaming: true,
        message: { id, role: 'assistant', content: [{ type: 'text', text: 'history-' + id }] } } })
      const delta = { type: 'streaming:delta', msgId: id, blockIdx: 0, kind: 'text' }
      active({ ...delta, sessionId: 'previous', appendText: 'stale' })
      active({ ...delta, appendText: '-ответ' })
    }
    active({ type: 'streaming:status', sessionId: 'previous', code: 503 })
    active({ type: 'streaming:status', code: 429, retryAfterMs: 2000 })
    await page.waitForFunction(() => window.historyEvents.stream.some(e => e[1] === 429))
    assert.deepEqual(await page.evaluate(() => window.historyEvents.stream), [
      [tab.id, 'alpha'], [tab.id, 'alpha', '-ответ'], [tab.id, 'beta'], [tab.id, 'beta', '-ответ'], [tab.id, 429, 2000],
    ])
    assert.equal(await text('alpha-ответ').count(), 0)
    await text('archive').waitFor()
  })
  await evidence.prove('replay', async () => {
    await page.evaluate(() => { window.historyEvents.live = [] })
    await page.locator('.conv-seg-strip [data-seg-key]').first().click()
    await page.waitForFunction(() => window.historyEvents.live.length > 0)
    assert.equal(await page.evaluate(() => window.historyEvents.live[0]), tab.id)
    await text('live').waitFor()
    assert.equal(await text('archive').count(), 0)
    for (const id of ['alpha-ответ', 'beta-ответ']) {
      await text(id).waitFor()
      assert.equal(await text(id).count(), 1)
    }
    await page.reload()
    await text('live').waitFor()
    for (const id of ['beta-ответ', 'alpha-ответ']) {
      await text(id).waitFor()
      assert.equal(await text(id).count(), 1)
    }
  })
  await writeFixture(t, browser, 'history-pages', { kind: 'partial-history-execution', checks: evidence.finish() })
})

test('five compactions remain navigable after resize and reconnect', { timeout: 30000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1920, height: 900 } })
  page.setDefaultTimeout(5000)
  await fixture.openPage(page)
  await page.getByRole('button', { name: 'No folder session', exact: true }).click()
  await firstConversation(page, 5000)
  const tab = await page.evaluate(async () => (await window.kaminBridge.listTabs())[0])
  await fixture.waitForPeer(tab.conversationId)
  const send = frame => fixture.send(tab.conversationId, frame)
  const stamp = n => new Date(Date.UTC(2026, 10, 1 + n)).toISOString()
  const row = n => ({ type: 'user', uuid: 'turn-' + n, _pos: 1000 * n + 100, timestamp: stamp(2 * n + 1),
    message: { role: 'user', content: 'conversation-' + n } })
  const strip = page.locator('.conv-seg-strip')
  const pills = strip.locator('[data-seg-key]')
  const text = n => page.getByText('conversation-' + n, { exact: true })
  const boundaries = []
  for (let i = 1; i <= 5; i++) {
    boundaries.push({ ts: stamp(2 * i) })
    send({ type: 'jsonl:status', status: 'watching', ...(i === 1 ? { replayComplete: true } : {}),
      segmentIndex: { boundaries, counts: Array(i + 1).fill(1) } })
    await pills.nth(i).waitFor()
  }
  send({ type: 'jsonl:entries', entries: [row(5)] })
  await text(5).waitFor()
  const all = page.getByRole('button', { name: 'All conversations' })
  const resize = width => strip.evaluate((el, width) => { el.parentElement.style.width = width }, width)
  await resize('300px')
  await all.click()
  assert.equal(await page.getByRole('menuitem').count(), 6)
  // Restore just enough width for all six pills, excluding the menu button.
  const fit = await strip.evaluate(el => {
    const style = getComputedStyle(el.parentElement)
    return el.scrollWidth + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) + 2
  })
  await resize(fit + 'px')
  await all.waitFor({ state: 'hidden' })
  await resize('300px')
  await all.waitFor()
  assert.equal(await all.getAttribute('aria-expanded'), 'false')
  await page.reload()
  await text(5).waitFor()
  await pills.nth(5).waitFor()
  for (const n of [0, 4, 1, 3, 2]) {
    await pills.nth(5 - n).click()
    const toTs = stamp(2 * n + 2)
    const req = await fixture.wait(f => f.type === 'jsonl:segment-request' && f.toTs === toTs && f.beforePos === undefined)
    const fromTs = n === 0 ? '' : stamp(2 * n)
    assert.equal(req.fromTs, fromTs)
    send({ type: 'jsonl:segment-response', fromTs, toTs, records: [row(n)], nextPos: 0 })
    await text(n).waitFor()
    assert.equal(await page.getByText(/^conversation-\d$/).count(), 1)
  }
  await pills.first().click()
  await text(5).waitFor()
  assert.equal(await page.getByText(/^conversation-\d$/).count(), 1)
})
