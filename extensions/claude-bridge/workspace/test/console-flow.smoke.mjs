import './linux-browser-only.mjs'
import { fixtureEvidence, writeFixture } from '../acceptance/fixture-evidence.mjs'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { firstConversation } from './fixtures/host-read.mjs'
import { previewFixture } from './fixtures/preview-fixture.mjs'

test('console waits for both views until the lagging browser closes', { timeout: 35000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const fast = await browser.newPage()
  const slow = await browser.newPage()
  const leaked = []
  fast.on('websocket', ws => ws.on('framesent', ({ payload }) => {
    if (ws.url().endsWith('/bridge') && JSON.parse(payload.toString()).channel === 'bridge:open-console') leaked.push(ws.url())
  }))
  await fixture.openPage(fast)
  await fast.getByRole('button', { name: 'No folder session', exact: true }).click()
  const deadline = Date.now() + 5000
  let tab
  while (!tab?.conversationId) {
    assert.ok(Date.now() < deadline, 'Missing conversation')
    await sleep(50)
    tab = await fast.evaluate(async () => (await window.kaminBridge.listTabs())[0])
  }
  const { id, conversationId: sessionId } = tab
  await fixture.waitForPeer(sessionId)
  await fixture.openPage(slow)
  const evidence = fixtureEvidence('console-flow', {
    focus: { ids: ['api:openPermissionConsole', 'send:bridge:open-console'],
      assertion: 'Only the active conversation opens the console at phone width and stale tab IDs are ignored.' },
    diagnostic: { ids: ['api:saveSessionDiag', 'invoke:diag:save'],
      assertion: 'Cancelling a diagnostic leaves the page usable and retry downloads the active session JSON.' },
    title: { ids: ['api:regenerateTitle', 'send:bridge:regenerate-title'],
      assertion: 'Auto-rename submits /rename once and a returned title reaches the header.' },
    io: { ids: ['api:sendInput', 'send:pty-input', 'api:resize', 'send:pty-resize'],
      assertion: 'Both windows can send input and the server receives the requested terminal size.' },
    draw: { ids: ['api:reportTerminalDrawn', 'send:pty-drawn', 'route:pty-drawn', 'api:onOutput', 'event:pty-output'],
      assertion: 'Both windows see identical stamped output. Acknowledgement waits for the slow window to disconnect.' },
    exit: { ids: ['api:onExit', 'event:pty-exit'],
      assertion: 'The remaining window receives the exit code of the same tab.' },
  })
  await evidence.prove('io', async () => {
    for (const [page, input] of [[fast, 'first Ω'], [slow, 'second Ω']]) {
      await page.evaluate(({ id, input }) => {
        const bridge = window.kaminBridge
        bridge.onOutput((tab, data, mark) => { if (tab === id) window.outputFrame = { data, mark } })
        bridge.onExit((tab, code) => { if (tab === id) window.exitCode = code })
        bridge.reportTerminalDrawn(id, 0)
        bridge.sendInput(id, input)
      }, { id, input })
      await fixture.wait(f => f.type === 'session:input' && f.data === input)
    }
    await fast.evaluate(id => window.kaminBridge.resize(id, 137, 51), id)
    await fixture.wait(f => f.type === 'session:resize' && f.cols === 137 && f.rows === 51)
  })
  await evidence.prove('draw', async () => {
    // Hold only the slow window's automatic xterm acknowledgements after
    // registration. Its normal receive path and socket teardown remain live.
    await slow.evaluate(() => {
      const send = WebSocket.prototype.send
      WebSocket.prototype.send = function (payload) {
        if (typeof payload === 'string' && payload.includes('"pty-drawn"')) return
        return send.call(this, payload)
      }
    })
    const data = 'x'.repeat(32768)
    fixture.send(sessionId, { type: 'session:output', sessionId, data, total: data.length })
    for (const page of [fast, slow]) {
      await page.waitForFunction(() => !!window.outputFrame, null, { timeout: 5000 })
      assert.deepEqual(await page.evaluate(() => window.outputFrame), { data, mark: 1 })
    }
    await fast.evaluate(id => {
      window.kaminBridge.reportTerminalDrawn(id, window.outputFrame.mark)
      window.kaminBridge.sendInput(id, 'fast acknowledged')
    }, id)
    await fixture.wait(f => f.type === 'session:input' && f.data === 'fast acknowledged')
    assert.equal(fixture.receivedFrames().some(f => f.type === 'session:drawn'), false)
    await slow.close()
    await fixture.wait(f => f.type === 'session:drawn' && f.total === data.length)
  })
  await evidence.prove('title', async () => {
    await fast.locator('.session-title').click()
    await fast.getByText('Auto-rename from chat', { exact: true }).click({ timeout: 3000 })
    await fixture.wait(f => f.type === 'session:submitText' && f.data === '/rename')
    fixture.send(sessionId, { type: 'session:title', title: 'Generated title' })
    await fast.locator('.session-title').filter({ hasText: 'Generated title' }).waitFor({ timeout: 3000 })
    assert.equal(fixture.receivedFrames().filter(f => f.type === 'session:submitText' && f.data === '/rename').length, 1)
  })
  await evidence.prove('diagnostic', async () => {
    const errors = []
    fast.on('pageerror', error => errors.push(error.message))
    const save = fast.getByText('Save session diagnostic', { exact: true })
    async function request() {
      if (!await save.isVisible()) await fast.locator('.session-title').click()
      await save.click({ timeout: 3000 })
    }
    await request()
    // The renaming message still waits in the chat and has a Cancel of its own.
    await fast.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click({ timeout: 3000 })
    await request()
    const [download] = await Promise.all([
      fast.waitForEvent('download', { timeout: 4000 }),
      fast.getByRole('button', { name: 'Download', exact: true }).click({ timeout: 3000 }),
    ])
    assert.ok(download.suggestedFilename().startsWith('session-diag-' + id + '-'))
    const chunks = []
    for await (const chunk of await download.createReadStream()) chunks.push(chunk)
    const json = JSON.parse(Buffer.concat(chunks).toString())
    assert.equal(json.tabId, id)
    assert.equal(json.storeCount, json.store.length)
    assert.ok(Array.isArray(json.render.visibleTail))
    assert.equal(await fast.getByText('Could not save session diagnostic').count(), 0)
    assert.deepEqual(errors, [])
  })
  await evidence.prove('focus', async () => {
    const layout = () => fast.evaluate(() => window.kaminBridge.invoke('workspace:shell:get'))
    const before = await layout()
    await fast.setViewportSize({ width: 390, height: 740 })
    const panel = fast.locator('section[aria-label="KBridge Console"]')
    await fast.locator('.ws-compact [aria-label="Show KBridge Console"]').waitFor({ timeout: 3000 })
    await fast.evaluate(() => window.kaminBridge.openPermissionConsole('stale-tab'))
    assert.equal(await panel.isVisible(), false)
    await fast.evaluate(id => window.kaminBridge.openPermissionConsole(id), id)
    await panel.waitFor({ timeout: 3000 })
    assert.deepEqual(await layout(), before)
    await fast.setViewportSize({ width: 1280, height: 840 })
    await fast.locator('.ws-shell:not(.ws-compact)').waitFor({ timeout: 3000 })
    await fast.evaluate(async () => {
      const b = window.kaminBridge
      await b.invoke('workspace:shell:update', { type: 'move', panel: 'console', slot: 'main' })
      await b.invoke('workspace:shell:update', { type: 'activate', panel: 'chat' })
    })
    await panel.waitFor({ state: 'hidden', timeout: 3000 })
    await fast.evaluate(id => window.kaminBridge.openPermissionConsole(id), id)
    await panel.waitFor({ timeout: 3000 })
    // The panel shows at once; the host stores the choice a moment later.
    await fast.waitForFunction(async () => (await window.kaminBridge.invoke('workspace:shell:get')).active.main === 'console', null, { timeout: 3000 })
    assert.deepEqual(leaked, [])
  })
  await evidence.prove('exit', async () => {
    fixture.send(sessionId, { type: 'session:exit', sessionId, code: 7 })
    await fast.waitForFunction(() => window.exitCode === 7, null, { timeout: 5000 })
  })
  await writeFixture(t, browser, 'console-flow', { kind: 'partial-console-flow', checks: evidence.finish() })
})

test('compact chat retains output before the first console open and keeps that terminal on return', { timeout: 35000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch({ headless: true, args: ['--disable-webgl'] })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 390, height: 760 } })
  page.setDefaultTimeout(5000)
  const button = name => page.getByRole('button', { name, exact: true })
  await fixture.openPage(page)
  await button('Toggle sessions sidebar').click()
  await button('No folder session').click()
  const { conversationId: sessionId } = await firstConversation(page, 5000)
  await fixture.waitForPeer(sessionId)
  await page.evaluate(() => {
    window.received = []
    window.kaminBridge.onOutput((_id, data) => window.received.push(data))
  })
  const output = data => fixture.send(sessionId, { type: 'session:output', sessionId, data })
  output('before-open\r\n')
  await page.waitForFunction(() => window.received.includes('before-open\r\n'))
  const screen = page.locator('.xterm-rows')
  assert.equal(await screen.count(), 0)
  await button('Show KBridge Console').click()
  await page.waitForFunction(() => document.querySelector('.xterm-rows')?.textContent.includes('before-open'))
  const original = await screen.elementHandle()
  await button('Show KBridge Chat').click()
  output('while-hidden\r\n')
  await page.waitForFunction(() => window.received.includes('while-hidden\r\n'))
  await button('Show KBridge Console').click()
  await page.waitForFunction(() => document.querySelector('.xterm-rows')?.textContent.includes('while-hidden'))
  assert.ok(await screen.evaluate((node, previous) => node === previous, original))
  assert.deepEqual((await screen.textContent()).match(/before-open|while-hidden/g), ['before-open', 'while-hidden'])
})
