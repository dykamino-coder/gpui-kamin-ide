import './linux-browser-only.mjs'
import { firstConversation, waitForHost } from './fixtures/host-read.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { fixtureEvidence, writeFixture } from '../acceptance/fixture-evidence.mjs'
import { previewFixture } from './fixtures/preview-fixture.mjs'

import { browserMcp } from './fixtures/browser-mcp.mjs'

const requestedSchema = { type: 'object', properties: {
  label: { type: 'string' }, count: { type: 'integer' }, flag: { type: 'boolean' },
} }
const expected = { label: 'false', count: 42, flag: false }

async function fill(page) {
  await page.getByPlaceholder('label', { exact: true }).fill('false')
  await page.getByPlaceholder('count', { exact: true }).fill('42')
  await page.locator('.widget-schema-field select').selectOption('false')
  await page.getByRole('button', { name: 'Submit', exact: true }).click()
}

test('a question survives reload and leaves both pages on answer or cancellation', { timeout: 45000 }, async t => {
  const evidence = fixtureEvidence('elicitation', {
    cli: { ids: ['api:onElicitationRequest', 'event:elicitation-request', 'api:onElicitationResolved',
      'event:elicitation-resolved', 'api:respondElicitation', 'send:elicitation-response', 'forward:packages/client/session/question-ledger.ts#channel'],
      assertion: 'CLI receives one typed answer after reload. A late answer is ignored and remote resolution removes the next question.' },
    retry: { ids: ['event:workspace:question-resolved'],
      assertion: 'An offline typed answer is retained, delivered automatically after reconnect, and retires once in both pages.' },
    legacy: { ids: ['api:connect', 'send:connect', 'api:disconnect', 'send:disconnect'],
      assertion: 'Disconnect publishes an empty tab list to both views while an MCP question stays live. Connect opens a fresh peer.' },
    mcp: { ids: ['api:onMcpElicitation', 'event:mcp-elicitation-request', 'api:onMcpElicitationResolved',
      'event:mcp-elicitation-resolved', 'api:respondMcpElicitation', 'send:mcp-elicitation-response:*'],
      assertion: 'The loopback MCP peer receives one typed answer. Cancellation and stream closure remove both copies without a reply.' },
  })
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch()
  const cleanup = new AsyncDisposableStack()
  t.after(() => cleanup.disposeAsync())
  cleanup.defer(() => browser.close())
  const a = await browser.newPage()
  const b = await browser.newPage()
  const pages = [a, b]
  const waitRead = (predicate, arg) => waitForHost(a, 6000, predicate, arg)
  for (const page of pages) page.setDefaultTimeout(6000)
  const receipts = pages.map(page => {
    const events = []
    page.on('websocket', socket => socket.on('framereceived', ({ payload }) => {
      const frame = JSON.parse(payload.toString())
      if (frame.channel === 'workspace:question-resolved') events.push(frame.args)
    }))
    return events
  })
  await fixture.openPage(a)
  await a.getByRole('button', { name: 'No folder session', exact: true }).click()
  const tab = await firstConversation(a, 6000)
  const { id, conversationId: sessionId } = tab
  await fixture.waitForPeer(sessionId)
  await fixture.openPage(b)
  const check = (message, state = 'visible') => Promise.all(pages.map(page =>
    page.locator('.widget-message').filter({ hasText: message }).waitFor({ state })))
  const send = frame => fixture.send(sessionId, { ...frame, sessionId })
  await evidence.prove('cli', async () => {
    const request = { type: 'elicitation:request', requestId: 'first', message: 'CLI question', toolName: 'Fixture', requestedSchema }
    send(request)
    await check(request.message)
    await fixture.openPage(a)
    await check(request.message)
    await fill(a)
    const answer = await fixture.wait(frame => frame.type === 'elicitation:response')
    assert.equal(answer.requestId, request.requestId)
    assert.equal(answer.action, 'accept')
    assert.deepEqual(answer.content, expected)
    send({ type: 'elicitation:resolved', requestId: 'first' })
    await check(request.message, 'hidden')
    await b.evaluate(tab => window.kaminBridge.respondElicitation('first', 'deny', undefined, tab), id)
    send({ ...request, requestId: 'second' })
    await check(request.message)
    send({ type: 'elicitation:resolved', requestId: 'second' })
    await check(request.message, 'hidden')
  })

  // As in the console: Escape cancels the form of a connector, and the turn goes on.
  for (const place of ['the form', 'the input']) {
    const message = `Key for ${place}?`, requestId = `escape-${place}`, start = fixture.receivedFrames().length
    send({ type: 'elicitation:request', requestId, message, toolName: 'elicitation', connector: { name: 'zel', message }, requestedSchema })
    await check(message)
    await a.getByPlaceholder('label', { exact: true }).fill('for the connector')
    if (place === 'the input') await a.locator('#prompt-input').focus()
    await a.keyboard.press('Escape')
    const answer = await fixture.wait(frame => frame.type === 'elicitation:response' && frame.requestId === requestId)
    assert.equal(answer.action, 'dismiss')
    assert.equal(await a.locator('#prompt-input').inputValue(), '')
    assert.deepEqual(fixture.receivedFrames().slice(start).map(frame => frame.type).filter(type => /escape|cancel|abort|interrupt|^input$/.test(type)), [])
    send({ type: 'elicitation:resolved', requestId })
    await check(message, 'hidden')
  }

  await evidence.prove('retry', async () => {
    const request = { type: 'elicitation:request', requestId: 'retry', message: 'Keep my answer', toolName: 'Fixture', requestedSchema }
    send(request)
    await check(request.message)
    // The chat is in front of the person: its card says it, no notice covers the tabs.
    for (const page of pages) assert.equal(await page.locator('.browser-notice').filter({ hasText: 'Keep my answer' }).count(), 0)
    for (const page of pages) assert.equal(await page.locator('dialog:modal').count(), 0)
    const start = fixture.receivedFrames().length
    await a.evaluate(id => window.kaminBridge.disconnectTab(id), id)
    await fixture.wait((frame, i) => i >= start && frame.type === 'session:end' && frame.handoff)
    send({ type: 'session:handoff', transferable: [] })
    await waitRead(async () => (await window.kaminBridge.getConnectionState()).status === 'disconnected')
    await fill(a)
    assert.equal(fixture.receivedFrames().filter(frame => frame.type === 'elicitation:response' && frame.requestId === 'retry').length, 0)
    await a.evaluate(id => window.kaminBridge.reconnectTab(id), id)
    await fixture.wait((frame, i) => i >= start && frame.type === 'session:resume' && frame.conversationId === sessionId)
    await waitRead(async cid => (await window.kaminBridge.getConnectionState()).sessionId === cid, sessionId)
    // The server announces open requests on reattach, then replays each card.
    // Reconciliation must deliver the retained answer without another click.
    send({ type: 'session:open-requests', elicitations: ['retry'], mcpCalls: [] })
    send(request)
    const answer = await fixture.wait(frame => frame.type === 'elicitation:response' && frame.requestId === 'retry')
    assert.deepEqual(answer.content, expected)
    assert.equal(answer.action, 'accept')
    send({ type: 'elicitation:resolved', requestId: 'retry' })
    await check(request.message, 'hidden')

    for (const events of receipts) assert.deepEqual(events.filter(args => args[0] === 'retry'),
      [['retry', id, 'elicitation-request']])
  })

  await evidence.prove('mcp', async () => {
    let close
    const peer = await browserMcp(cleanup, fixture.root, 'questions', (frame, res) => {
      if (!frame.method) {
        res.writeHead(202)
        res.end()
        close()
        return true
      }
      if (frame.method !== 'prompts/get') return false
      const topic = frame.params.arguments.topic
      const event = data => res.write('data: ' + JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n\n')
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      event({ id: topic, method: 'elicitation/create', params: { message: topic, requestedSchema } })
      close = () => {
        if (topic === 'Peer cancels') event({ method: 'notifications/cancelled', params: { requestId: topic } })
        event({ id: frame.id, result: { messages: [] } })
        res.end()
      }
      return true
    })
    const server = await a.evaluate(url => window.kaminBridge.addMcpServer({
      name: 'question_fixture', type: 'http', url, enabled: true,
    }), peer.url)
    await waitRead(async id => (await window.kaminBridge.getMcpServers())
      .some(s => s.id === id && s.status === 'connected'), server.id)
    for (const topic of ['Peer asks', 'Peer cancels', 'Stream closes']) {
      await a.evaluate(([id, topic]) => {
        window.pending = window.kaminBridge.getMcpPrompt(id, 'prompt_1', { topic })
      }, [server.id, topic])
      await check(topic)
      if (topic === 'Peer asks') {
        for (const page of pages) await page.evaluate(() => {
          window.kaminBridge.onTabListChanged(tabs => { window.tabIds = tabs.map(tab => tab.id) })
        })
        await a.evaluate(() => window.kaminBridge.disconnect())
        for (const page of pages) await page.waitForFunction(() => window.tabIds?.length === 0)
        assert.deepEqual(await b.evaluate(() => window.kaminBridge.listTabs()), [])
        await a.evaluate(async () => window.kaminBridge.connect(await window.kaminBridge.getConfig()))
        for (const page of pages) await page.waitForFunction(old => window.tabIds?.length === 1 && window.tabIds[0] !== old, id)
        await waitRead(async old => {
          const state = await window.kaminBridge.getConnectionState()
          return state.status === 'connected' && state.sessionId && state.sessionId !== old
        }, sessionId)
        await fixture.openPage(b)
        await check(topic)
        await fill(b)
      }
      else close()
      await check(topic, 'hidden')
      assert.ok((await a.evaluate(() => window.pending)).ok)
    }
    assert.deepEqual(peer.requests.filter(frame => !frame.method), [
      { jsonrpc: '2.0', id: 'Peer asks', result: { action: 'accept', content: expected } },
    ])
  })
  await evidence.prove('legacy', async () => {
    const tabs = await b.evaluate(() => window.kaminBridge.listTabs())
    assert.equal(tabs.length, 1)
    assert.notEqual(tabs[0].id, id)
    assert.notEqual(tabs[0].conversationId, sessionId)
    await fixture.waitForPeer(tabs[0].conversationId)
  })
  assert.deepEqual(fixture.receivedFrames().filter(frame => frame.type === 'elicitation:response').map(f => f.requestId),
    ['first', 'escape-the form', 'escape-the input', 'retry'])
  await writeFixture(t, browser, 'elicitation', { kind: 'partial-elicitation', checks: evidence.finish() })
})

test('a question of another chat is announced, and its notice goes once that chat is in front', { timeout: 30000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(6000)
  await fixture.openPage(page)
  await page.getByRole('button', { name: 'No folder session', exact: true }).click()
  const first = await firstConversation(page, 6000)
  await fixture.waitForPeer(first.conversationId)
  await page.evaluate(() => window.kaminBridge.createTab({}))
  await waitForHost(page, 6000, async id => (await window.kaminBridge.getActiveTab()) !== id, first.id)
  fixture.send(first.conversationId, { type: 'elicitation:request', sessionId: first.conversationId, requestId: 'behind',
    message: 'Which harbour?', toolName: 'Fixture', requestedSchema })
  const notice = page.locator('.browser-notice').filter({ hasText: 'Which harbour?' })
  await notice.waitFor()
  // The notice clears on return. The row still waits for an answer.
  const mark = page.locator('.ws-session-row').getByRole('img', { name: 'Waiting for you' })
  await mark.waitFor()
  assert.equal(await mark.count(), 1)
  await page.evaluate(id => window.kaminBridge.switchTab(id), first.id)
  await page.locator('.widget-message').filter({ hasText: 'Which harbour?' }).waitFor()
  await notice.waitFor({ state: 'hidden' })
  await mark.waitFor()
  await fill(page)
  const answer = await fixture.wait(frame => frame.type === 'elicitation:response' && frame.requestId === 'behind')
  assert.deepEqual(answer.content, expected)
  fixture.send(first.conversationId, { type: 'elicitation:resolved', sessionId: first.conversationId, requestId: 'behind' })
  await mark.waitFor({ state: 'hidden' })
})

test('a question of the chat behind another panel of the dock is announced, and its notice goes once the chat is back', { timeout: 30000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(6000)
  await fixture.openPage(page)
  await page.getByRole('button', { name: 'No folder session', exact: true }).click()
  const { conversationId } = await firstConversation(page, 6000)
  await fixture.waitForPeer(conversationId)
  const ask = (requestId, message) => fixture.send(conversationId, { type: 'elicitation:request', sessionId: conversationId, requestId, message, toolName: 'Fixture', requestedSchema })
  const notice = message => page.locator('.browser-notice').filter({ hasText: message })
  const card = message => page.locator('.widget-message').filter({ hasText: message })
  const layout = operation => page.evaluate(operation => window.kaminBridge.invoke('workspace:shell:update', operation), operation)
  await layout({ type: 'move', panel: 'console', slot: 'main' })
  await layout({ type: 'activate', panel: 'console' })
  await page.locator('#content-area').waitFor({ state: 'hidden' })
  ask('covered', 'Which harbour?')
  await notice('Which harbour?').waitFor()
  await layout({ type: 'activate', panel: 'chat' })
  await card('Which harbour?').waitFor()
  await notice('Which harbour?').waitFor({ state: 'hidden' })
  ask('seen', 'Which pier?')
  await card('Which pier?').waitFor()
  assert.equal(await notice('Which pier?').count(), 0)
})
