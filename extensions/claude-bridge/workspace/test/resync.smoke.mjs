import './linux-browser-only.mjs'
import { firstConversation } from './fixtures/host-read.mjs'
import { framesOf } from './fixtures/socket-frames.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { fixtureEvidence, writeFixture } from '../acceptance/fixture-evidence.mjs'
import { previewFixture } from './fixtures/preview-fixture.mjs'

test('a resumed document reconciles unanswered questions and SDK sync reads one complete snapshot', { timeout: 35000 }, async t => {
  const evidence = fixtureEvidence('resync', {
    resume: { ids: ['event:bridge:reconnected', 'send:workspace:sync', 'event:workspace:snapshot-start',
      'event:workspace:snapshot-end', 'forward:packages/host/catch-up.ts#frame.channel'],
      assertion: 'After a real socket detach the kept document requests sync and applies only the surviving prompt without losing the unsent answer.' },
    roundtrip: { ids: ['forward:packages/browser-client/src/transport.ts#channel'],
      assertion: 'After persisted pagehide the same document can invoke tab:list and send an answer once. Final retirement blocks both paths.' },
    client: { ids: ['route:workspace:snapshot-start', 'route:workspace:snapshot-end'],
      assertion: 'Two simultaneous SDK sync callers share one tagged replay, receive independent copies and observe the active transcript status and question before completion.' },
  })
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const a = await browser.newPage()
  const b = await browser.newPage()
  for (const page of [a, b]) page.setDefaultTimeout(6000)
  const sockets = []
  a.on('websocket', ws => {
    if (!ws.url().endsWith('/bridge')) return
    const frames = [], statuses = []
    sockets.push({ ws, frames, statuses })
    for (const event of ['framesent', 'framereceived']) ws.on(event, ({ payload }) => {
      for (const frame of framesOf(payload)) {
        if (frame.channel === 'jsonl-status') statuses.push(frame)
        if (['workspace:sync', 'workspace:snapshot-start', 'workspace:snapshot-end', 'elicitation-request'].includes(frame.channel))
          frames.push(frame)
      }
    })
  })
  await fixture.openPage(a)
  await a.getByRole('button', { name: 'No folder session', exact: true }).click()
  const tab = await firstConversation(a, 6000)
  const { id, conversationId: sessionId } = tab
  await fixture.waitForPeer(sessionId)
  await fixture.openPage(b)
  const question = requestId => fixture.send(sessionId, {
    type: 'elicitation:request', sessionId, requestId, toolName: 'AskUserQuestion', message: requestId,
    requestedSchema: { type: 'object', properties: { [requestId]: { type: 'string' } } },
  })
  const input = (page, name) => page.getByPlaceholder(name, { exact: true })
  const transition = type => window.dispatchEvent(new PageTransitionEvent(type, { persisted: true }))
  await evidence.prove('resume', async () => {
    question('keep')
    question('withdraw')
    for (const page of [a, b]) await input(page, 'withdraw').waitFor()
    await input(a, 'keep').fill('local unsent answer')
    const closed = sockets.at(-1).ws.waitForEvent('close', { timeout: 6000 })
    await a.evaluate(transition, 'pagehide')
    await closed
    await b.evaluate(id => window.kaminBridge.respondElicitation('withdraw', 'deny', undefined, id), id)
    await fixture.wait(frame => frame.type === 'elicitation:response' && frame.requestId === 'withdraw')
    await input(b, 'withdraw').waitFor({ state: 'detached' })
    assert.equal(await input(a, 'withdraw').count(), 1)
    await a.evaluate(transition, 'pageshow')
    await input(a, 'withdraw').waitFor({ state: 'detached' })
    assert.equal(await input(a, 'keep').inputValue(), 'local unsent answer')
    assert.equal(await input(b, 'keep').inputValue(), '')
    assert.equal(sockets.length, 2)
    const { frames } = sockets.at(-1)
    assert.deepEqual(frames.map(frame => frame.channel), [
      'workspace:sync', 'workspace:snapshot-start', 'elicitation-request', 'workspace:snapshot-end',
    ])
    assert.equal(frames[1].args[1], id)
    assert.equal(frames[2].args[0], id)
    assert.equal(frames[2].args[1].requestId, 'keep')
  })
  await evidence.prove('client', async () => {
    const entry = fileURLToPath(new URL('../../packages/browser-client/src/index.ts', import.meta.url))
    const sdk = await build({ entryPoints: [entry], bundle: true, write: false, platform: 'browser', format: 'esm' })
    await a.route('**/sync-sdk.js', route => route.fulfill({ body: sdk.outputFiles[0].text, contentType: 'text/javascript' }))
    const result = await a.evaluate(async () => {
      const { createBridgeClient } = await import('/sync-sdk.js')
      const client = createBridgeClient()
      const order = []
      client.on('workspace:snapshot-start', () => order.push('start'))
      client.onElicitation((tab, data) => order.push([tab, data.requestId]))
      client.on('workspace:snapshot-end', () => order.push('end'))
      await client.connect()
      try {
        const [one, two] = await Promise.all([client.sync(), client.sync()])
        one.tabs[0].id = 'edited'
        return { order, active: two.active, ids: two.tabs.map(t => t.id), local: client.tabs().map(t => t.id) }
      } finally { client.disconnect() }
    })
    assert.deepEqual(result, { order: ['start', [id, 'keep'], 'end'], active: id, ids: [id], local: [id] })
    const { frames } = sockets.at(-1)
    assert.equal(frames.filter(frame => frame.channel === 'workspace:sync').length, 1)
    const serial = frames[0].args[0].syncId
    assert.ok(Number.isSafeInteger(serial))
    const { statuses } = sockets.at(-1)
    assert.equal(statuses.length, 2)
    assert.deepEqual(statuses.map(f => [f.syncId, f.args[0]]), [[serial, id], [serial, id]])
    assert.deepEqual(statuses[0].args[1], { status: 'watching', replayComplete: false })
    assert.deepEqual(frames.slice(1).map(f => f.syncId), [serial, serial, serial])
  })
  await evidence.prove('roundtrip', async () => {
    assert.deepEqual(await a.evaluate(async () => (await window.kaminBridge.listTabs()).map(t => t.id)), [id])
    await a.getByRole('button', { name: 'Submit', exact: true }).click()
    const answer = await fixture.wait(frame => frame.type === 'elicitation:response' && frame.requestId === 'keep')
    assert.deepEqual(answer.content, { keep: 'local unsent answer' })
    await input(b, 'keep').waitFor({ state: 'detached' })
    assert.deepEqual(await a.evaluate(async id => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: false }))
      const b = window.kaminBridge
      const retired = async run => {
        try { await run(); return false }
        catch (error) { return /page was closed/.test(error.message) }
      }
      return [await retired(() => b.listTabs()), await retired(() => b.switchTab(id))]
    }, id), [true, true])
    assert.equal(fixture.receivedFrames().filter(f => f.type === 'elicitation:response' && f.requestId === 'keep').length, 1)
  })
  await writeFixture(t, browser, 'resync', { kind: 'partial-resync', checks: evidence.finish() })
})
