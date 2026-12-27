import './linux-browser-only.mjs'
import { firstConversation } from './fixtures/host-read.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { previewFixture } from './fixtures/preview-fixture.mjs'
import { fixtureEvidence, writeFixture } from '../acceptance/fixture-evidence.mjs'

test('a short replay retries the same page when the server has not opened its history file', { timeout: 20000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  await fixture.openPage(page)
  await page.getByRole('button', { name: 'No folder session', exact: true }).click()
  await firstConversation(page, 5000)
  const tab = await page.evaluate(async () => (await window.kaminBridge.listTabs())[0])
  await fixture.waitForPeer(tab.conversationId)
  const send = frame => fixture.send(tab.conversationId, frame)
  const row = (uuid, pos) => ({
    type: 'user', uuid, parentUuid: pos ? 'picture' : null, _pos: pos, timestamp: new Date(1700000000000 + pos).toISOString(),
    message: { role: 'user', content: uuid },
  })
  const beforePos = 3024871
  const request = f => f.type === 'jsonl:segment-request' && f.beforePos === beforePos
  send({ type: 'jsonl:status', status: 'watching', replayComplete: true })
  send({ type: 'jsonl:entries', entries: [row('tail-after-image', beforePos)] })
  await fixture.wait(request)
  const frame = { type: 'jsonl:segment-response', fromTs: '', toTs: '', beforePos, nextPos: 0 }
  send({ ...frame, records: [], bytesRead: 0 })
  const deadline = Date.now() + 5000
  while (fixture.receivedFrames().filter(request).length < 2 && Date.now() < deadline) await page.waitForTimeout(50)
  assert.equal(fixture.receivedFrames().filter(request).length, 2)
  send({ ...frame, records: [
    row('recovered-before-image', 0),
    { type: 'assistant', uuid: 'picture', parentUuid: 'recovered-before-image', _pos: 200, timestamp: new Date(1700000000200).toISOString(),
      message: { role: 'assistant', content: [{ type: 'text', text: 'image caption' }] } },
  ], bytesRead: beforePos, endPos: beforePos })
  await page.locator('.chat-panel [data-row-key="recovered-before-image"]').waitFor()
  assert.equal(await page.locator('.chat-panel [data-row-key="tail-after-image"]').count(), 1)
})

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
    await page.locator('.conv-seg-strip [data-seg-key]').last().click()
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
  await page.setViewportSize({ width: 430, height: 650 })
  await pills.last().hover()
  assert.match(await pills.last().getAttribute('data-tooltip'), /Current.*from/)
  const box = await strip.boundingBox()
  assert.ok(box.width < 35 && box.height > box.width)
  assert.equal(await pills.count(), 6)
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.reload()
  await text(5).waitFor()
  await pills.nth(5).waitFor()
  for (const n of [0, 4, 1, 3, 2]) {
    await pills.nth(n).click()
    const toTs = stamp(2 * n + 2)
    const req = await fixture.wait(f => f.type === 'jsonl:segment-request' && f.toTs === toTs && f.beforePos === undefined)
    const fromTs = n === 0 ? '' : stamp(2 * n)
    assert.equal(req.fromTs, fromTs)
    send({ type: 'jsonl:segment-response', fromTs, toTs, records: [row(n)], nextPos: 0 })
    await text(n).waitFor()
    assert.equal(await page.getByText(/^conversation-\d$/).count(), 1)
  }
  await pills.last().click()
  await text(5).waitFor()
  assert.equal(await page.getByText(/^conversation-\d$/).count(), 1)
})

test('virtual scroll crosses compact boundaries, keeps its anchor and returns to live', { timeout: 30000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1100, height: 720 } })
  page.setDefaultTimeout(5000)
  await fixture.openPage(page)
  await page.getByRole('button', { name: 'No folder session', exact: true }).click()
  await firstConversation(page, 5000)
  const tab = await page.evaluate(async () => (await window.kaminBridge.listTabs())[0])
  await fixture.waitForPeer(tab.conversationId)
  const send = frame => fixture.send(tab.conversationId, frame)
  const stamp = n => new Date(Date.UTC(2026, 10, 1, 0, n)).toISOString()
  const row = n => ({ type: 'user', parentUuid: n===281 || n===161 ? 'compact-'+(n-1) : 'row-'+(n-1), uuid: 'row-' + n, _pos: n * 100, timestamp: stamp(n),
    message: { role: 'user', content: 'message-' + n + ' ' + 'variable length '.repeat(n % 7) } })
  const group = (start, n) => Array.from({ length: n }, (_, i) => row(start + i))
  const boundary = n => ({ type: 'system', subtype: 'compact_boundary', uuid: 'compact-' + n, _pos: n * 100, timestamp: stamp(n) })
  send({ type: 'jsonl:status', status: 'watching', replayComplete: true,
    segmentIndex: { boundaries: [{ ts: stamp(160) }, { ts: stamp(280) }], counts: [160,119,39] } })
  send({ type: 'jsonl:entries', entries: [boundary(280), ...group(281,39)] })
  const host = page.locator('.chat-panel').first()
  const rows = host.locator('[data-row-key]')
  const key = n => host.locator('[data-row-key="row-' + n + '"]')
  await key(319).waitFor()
  const rail = page.getByRole('navigation', { name: 'Conversation history' })
  const marker = rail.locator('button').first()
  await marker.hover()
  assert.match(await marker.getAttribute('data-tooltip'), /2026/)
  // Hovering a different date must not obscure the actual reading position.
  const bars = await rail.locator('button span').evaluateAll(elements => elements.map(el => ({
    y: el.getBoundingClientRect().top, width: el.getBoundingClientRect().width, color: getComputedStyle(el).color,
  })))
  assert.equal(bars[1].y - bars[0].y, 8)
  assert.deepEqual(bars.map(bar => bar.width), [10, 10, 20])
  if (await page.evaluate(() => document.documentElement.dataset.theme === 'dark'))
    assert.equal(bars[2].color, 'rgb(255, 255, 255)')
  assert.equal(await rail.locator('button').last().getAttribute('aria-current'), 'true')
  const top = async () => {
    await host.hover()
    await page.mouse.wheel(0, -100000)
    await page.waitForTimeout(180)
    assert.ok(await rows.count() <= 112)
  }
  for (let i=0; i<4 && !await key(281).count(); i++) await top()
  await top()
  const req = await fixture.wait(f => f.type === 'jsonl:segment-request' && f.beforePos === 28000)
  const before = (await key(281).boundingBox()).y
  send({ type: 'jsonl:segment-response', fromTs: '', toTs: '', beforePos: req.beforePos,
    records: [boundary(160), ...group(161,119)], nextPos: 16000 })
  await key(279).waitFor()
  await page.waitForTimeout(180)
  const after = (await key(281).boundingBox()).y
  assert.ok(Math.abs(after - before) < 5, 'prepend moved the reader from ' + before + ' to ' + after)
  for (let i=0; i<6 && !await key(161).count(); i++) await top()
  await top()
  await fixture.wait(f => f.type === 'jsonl:segment-request' && f.beforePos === 16000)
  send({ type: 'jsonl:segment-response', fromTs: '', toTs: '', beforePos: 16000, records: group(0,160), nextPos: 0 })
  for (let i=0; i<10 && !await key(0).count(); i++) await top()
  await key(0).waitFor()
  assert.equal(await key(319).count(), 0)
  await rail.locator('button[aria-current=true][data-seg-key=seg0]').waitFor()
  await page.locator('.conv-seg-strip button').last().click()
  await key(319).waitFor()
  assert.ok(await rows.count() <= 112)
})

test('virtual scroll beyond the live store releases and reloads cold pages', { timeout: 30000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1100, height: 720 } })
  page.setDefaultTimeout(5000)
  await fixture.openPage(page)
  await page.getByRole('button', { name: 'No folder session', exact: true }).click()
  await firstConversation(page, 5000)
  const tab = await page.evaluate(async () => (await window.kaminBridge.listTabs())[0])
  await fixture.waitForPeer(tab.conversationId)
  const send = f => fixture.send(tab.conversationId, f)
  const row = n => ({ type: 'user', uuid: 'm-' + n, parentUuid: 'm-' + (n-1), _pos: n*100,
    timestamp: new Date(1700000000000 + n*1000).toISOString(), message: {role:'user',content:'cold page ' + n} })
  const rows = (start, count) => Array.from({length:count}, (_,i) => row(start+i))
  send({ type: 'jsonl:status', status: 'watching', replayComplete: true })
  if(Number(process.env.COLD_DELAY)>7) await page.waitForTimeout(12*(Number(process.env.COLD_DELAY)-7))
  send({ type: 'jsonl:entries', entries: [
    ...Array.from({length:3960}, (_,i) => ({ type:'mode', uuid:'mode'+i, _pos:8000+i, timestamp:new Date(1700000080000+i).toISOString() })),
    ...rows(120,40),
  ] })
  const host = page.locator('.chat-panel').first()
  const key = n => host.locator('[data-row-key="m-' + n + '"]')
  await host.evaluate(el => {
    window.trace = []
    const sample = (what) => {
      const rows = el.querySelectorAll('[data-row-key]')
      const held = Object.values(window.__jsonlEntries??{})[0] ?? []
      return [what,held.length,held[0]?._pos,[...el.querySelectorAll('[data-cursor]')].map(e=>[e.dataset.cursor,e.dataset.loaded]),el.scrollTop,el.scrollHeight,el.clientHeight,rows[0]?.dataset.rowKey,rows[rows.length-1]?.dataset.rowKey]
    }
    let prev = ''
    const record = what => {
      const row = sample(what)
      if (prev !== String(row)) window.trace.push([Math.round(performance.now()),...row])
      prev = String(row)
      if(window.trace.length>40) window.trace.shift()
    }
    el.addEventListener('wheel', () => record('wheel'), true)
    el.addEventListener('scroll', () => record('scroll'), true)
    const paint = () => {record('paint');requestAnimationFrame(paint)}
    paint()
  })
  let stage = 'start'
  const slow = Number(process.env.COLD_DELAY)
  const mark = async label => console.log('MARK',label,JSON.stringify(await page.evaluate(()=>window.trace.at(-1))))
  try {
  await key(159).waitFor()
  const up = async () => {
    await host.hover()
    await page.mouse.wheel(0, -100000)
    await page.waitForTimeout(200)
  }
  const reply = (beforePos, n) => send({type:'jsonl:segment-response',beforePos,fromTs:'',toTs:'',records:rows(n,40),nextPos:n*100})
  await mark('wheel')
  await up()
  await up()
  stage = 'request-8000-1'
  await fixture.wait(f => f.type === 'jsonl:segment-request' && f.beforePos === 8000)
  stage='after-8000'
  reply(8000,40)
  await key(79).waitFor()
  await mark('wheel')
  await up()
  await up()
  stage = 'request-4000-2'
  await fixture.wait(f => f.type === 'jsonl:segment-request' && f.beforePos === 4000)
  stage='after-'+stage
  reply(4000,0)
  await key(39).waitFor()
  await page.waitForTimeout(250)
  await up()
  await key(0).waitFor()
  await page.evaluate(()=>window.__scrollChatToBottom())
  await key(0).waitFor({state:'detached'})
  await mark('dropped')

  // Dropping the old window and mounting the tail are separate renders.
  // Start the return gesture from the same visible tail as the first one.
  await key(159).waitFor()
  await mark('wheel')
  await up()
  await up()
  stage = 'request-4000-3'
  await fixture.wait(f => f.type === 'jsonl:segment-request' && f.beforePos === 4000 &&
    fixture.receivedFrames().filter(frame => frame.type === f.type && frame.beforePos === f.beforePos).length >= 2)
  stage='after-'+stage
  reply(4000,0)
  await key(0).waitFor()
  await page.evaluate(()=>window.__scrollChatToBottom())
  await key(159).waitFor()
  } catch (error) {
    console.log('COLD_TRACE',stage, JSON.stringify(fixture.receivedFrames().filter(f => f.type === 'jsonl:segment-request').map(f=>f.beforePos)), JSON.stringify(await page.evaluate(()=>window.trace)))
    throw error
  }
})
