import './linux-browser-only.mjs'
import { checkVoice } from './fixtures/voice.mjs'
import { firstConversation } from './fixtures/host-read.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { fixtureEvidence, writeFixture } from '../acceptance/fixture-evidence.mjs'
import { previewFixture } from './fixtures/preview-fixture.mjs'

test('log boundaries and session events stay consistent across two pages', { timeout: 35000 }, async t => {
  const evidence = fixtureEvidence('session-events', {
    bound: { ids: ['api:reportBoundTab', 'send:chat:bound', 'send:diag:renderer-sample'],
      assertion: 'Both views report the displayed tab and send numeric chat retention counters.' },
    warm: { ids: ['api:warmSession', 'send:session:warm'],
      assertion: 'Typing into a sleeping chat wakes it once per sleep cycle without submitting the draft.' },
    voice: { ids: ['api:whisperTranscribe', 'invoke:whisper:transcribe'],
      assertion: 'Whisper returns an HTTP failure without private details, then accepts a full five-minute mono WAV.' },
    log: { ids: ['api:listLogs', 'invoke:logs:list', 'api:onLogEntry', 'event:logs:entry'],
      assertion: 'Both pages receive a sequenced warning identical to its redacted snapshot entry.' },
    clear: { ids: ['api:clearLogs', 'invoke:logs:clear', 'api:onLogsCleared', 'event:logs:cleared'],
      assertion: 'Both pages receive the clear boundary, remove the old entry and see a later warning.' },
    session: { ids: ['api:onSessionTitle', 'event:session:title', 'api:onSessionActivity', 'event:session:activity',
      'api:onSessionUsage', 'event:session:usage', 'api:onAgentSpawned', 'event:agent-spawned'],
      assertion: 'Both pages receive title, hook activity, context usage and child agent identity for the correct tab.' },
    tree: { ids: ['api:onTreeUpdate', 'event:tree-update', 'api:requestTreeUpdate', 'send:tree:request'],
      assertion: 'A second request maps server session IDs to local tabs without losing the agent child.' },
  })
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const a = await browser.newPage()
  const b = await browser.newPage()
  const pages = [a, b]
  const sent = new Map()
  for (const page of pages) {
    page.setDefaultTimeout(6000)
    const frames = []
    sent.set(page, frames)
    page.on('websocket', socket => socket.on('framesent', ({ payload }) => {
      if (payload.length > 4096) return
      const frame = JSON.parse(payload.toString())
      if (['chat:bound', 'diag:renderer-sample', 'session:warm'].includes(frame.channel)) frames.push(frame)
    }))
  }
  await fixture.openPage(a)
  await a.getByRole('button', { name: 'No folder session', exact: true }).click()
  const tab = await firstConversation(a, 6000)
  const { id, conversationId: sessionId } = tab
  await fixture.waitForPeer(sessionId)
  await fixture.openPage(b)
  for (const page of pages) await page.evaluate(() => {
    const bridge = window.kaminBridge
    const data = window.eventsSeen = { logs: [], clears: [], trees: [] }
    bridge.onLogEntry(entry => { if (entry.message.startsWith('Fixture log entry')) data.logs.push(entry) })
    bridge.onLogsCleared(seq => data.clears.push(seq))
    bridge.onTreeUpdate(tree => data.trees.push(tree))
    bridge.onSessionTitle((tab, title) => { data.title = [tab, title] })
    bridge.onSessionActivity((tab, activity) => { data.activity = [tab, activity] })
    bridge.onSessionUsage((tab, usage) => { data.usage = [tab, usage] })
    bridge.onAgentSpawned((tab, agent) => { data.agent = [tab, agent] })
  })
  const list = page => page.evaluate(async () => (await window.kaminBridge.listLogs())
    .filter(entry => entry.message.startsWith('Fixture log entry')))
  let first
  await evidence.prove('log', async () => {
    fixture.log()
    for (const page of pages) {
      await page.waitForFunction(() => window.eventsSeen.logs.length)
      const entry = await page.evaluate(() => window.eventsSeen.logs[0])
      assert.equal(entry.message, 'Fixture log entry [workspace credential]')
      assert.equal(entry.level, 'warn')
      assert.ok(Number.isSafeInteger(entry.seq))
      first ??= entry
      assert.deepEqual(entry, first)
      assert.deepEqual(await list(page), [entry])
    }
  })
  await evidence.prove('clear', async () => {
    await b.evaluate(() => window.kaminBridge.clearLogs())
    for (const page of pages) {
      await page.waitForFunction(() => window.eventsSeen.clears.length)
      assert.ok(await page.evaluate(() => window.eventsSeen.clears[0]) >= first.seq)
      assert.deepEqual(await list(page), [])
    }
    fixture.log()
    for (const page of pages) {
      await page.waitForFunction(() => window.eventsSeen.logs.length === 2)
      const rows = await list(page)
      assert.equal(rows.length, 1)
      assert.ok(rows[0].seq > await page.evaluate(() => window.eventsSeen.clears[0]))
    }
  })
  const send = frame => fixture.send(sessionId, { ...frame, sessionId })
  const agent = { parentSessionId: sessionId, childSessionId: 'child', agentName: 'reader', description: 'Read fixture' }
  await evidence.prove('bound', async () => {
    send({ type: 'jsonl:status', status: 'watching', replayComplete: true })
    send({ type: 'jsonl:entries', entries: [{ type: 'assistant', uuid: 'shown', _ord: 1,
      message: { role: 'assistant', content: [{ type: 'text', text: 'Bound transcript' }] } }] })
    for (const page of pages) {
      await page.getByText('Bound transcript', { exact: true }).first().waitFor()
      await page.evaluate(() => window.kaminBridge.listTabs())
      assert.equal(sent.get(page).findLast(frame => frame.channel === 'chat:bound')?.args[0], id)
      const sample = sent.get(page).find(frame => frame.channel === 'diag:renderer-sample')?.args[0]
      assert.equal(sample?.role, 'chat')
      for (const key of ['retainedTabs', 'retainedEntries', 'activeEntries']) assert.ok(Number.isInteger(sample[key]))
    }
  })
  await evidence.prove('warm', async () => {
    const prompt = a.locator('#prompt-input')
    for (let cycle = 1; cycle <= 2; cycle++) {
      send({ type: 'session:activity', hibernation: 'asleep' })
      await a.waitForFunction(() => window.eventsSeen.activity?.[1]?.hibernation === 'asleep')
      const start = fixture.receivedFrames().length
      await prompt.fill('a')
      await prompt.pressSequentially('bc')
      await b.waitForFunction(() => document.querySelector('#prompt-input')?.value === 'abc')
      await fixture.wait((frame, i) => i >= start && frame.type === 'session:warm')
      send({ type: 'session:activity', hibernation: 'awake' })
      await a.waitForFunction(() => window.eventsSeen.activity?.[1]?.hibernation === 'awake')
      assert.equal(fixture.receivedFrames().filter(frame => frame.type === 'session:warm').length, cycle,
        JSON.stringify({ cycle, before: fixture.receivedFrames().slice(0, start).filter(f => f.type === 'session:warm').length,
          perPage: pages.map(page => sent.get(page).filter(frame => frame.channel === 'session:warm').length) }))
      await prompt.fill('')
      await b.waitForFunction(() => document.querySelector('#prompt-input')?.value === '')
    }
    assert.ok(!fixture.receivedFrames().some(frame => frame.type === 'session:submitText'))
  })
  await evidence.prove('voice', () => checkVoice(t, a))
  await evidence.prove('session', async () => {
    const activity = { rawTitle: 'Working', isWorking: true, hookDriven: true, waiting: false, promptReady: false }
    const usage = { windows: [], contextPercent: 23, contextWindowSize: 200000, model: 'fixture', effort: 'high',
      observedAt: new Date().toISOString() }
    send({ type: 'session:title', title: 'Fixture event' })
    send({ type: 'session:activity', ...activity })
    send({ type: 'session:usage', usage })
    send({ type: 'session:agent-spawned', ...agent })
    for (const page of pages) {
      await page.waitForFunction(() => !!window.eventsSeen.agent)
      const seen = await page.evaluate(() => window.eventsSeen)
      assert.deepEqual(seen.title, [id, 'Fixture event'])
      assert.deepEqual(seen.activity, [id, activity])
      assert.deepEqual(seen.usage, [id, usage])
      assert.deepEqual(seen.agent, [id, agent])
    }
    // A retired CLI cannot clear the live turn. The next hook only changes waiting.
    fixture.send(sessionId, { type: 'session:activity', sessionId: 'old', hookDriven: true,
      isWorking: false, promptReady: true })
    send({ type: 'session:activity', hookDriven: true, waiting: true })
    for (const page of pages) {
      await page.waitForFunction(() => window.eventsSeen.activity?.[1]?.waiting === true)
      const { working, promptReady } = await page.evaluate(() => window.bridgeCmd.state())
      assert.equal(working, true)
      assert.equal(promptReady, false)
    }
  })
  await evidence.prove('tree', async () => {
    const child = { id: 'child', type: 'agent', label: 'reader', children: [] }
    send({ type: 'session:tree-update', tree: [{ type: 'session', id: sessionId, children: [child] }] })
    for (const page of pages) {
      await page.waitForFunction(() => window.eventsSeen.trees.at(-1)?.[0]?.children?.[0]?.id === 'child')
      const node = await page.evaluate(() => window.eventsSeen.trees.at(-1)[0])
      assert.equal(node.id, id)
      assert.deepEqual(node.children, [child])
    }
    await b.evaluate(() => { window.eventsSeen.trees = []; window.kaminBridge.requestTreeUpdate() })
    await b.waitForFunction(() => window.eventsSeen.trees.length)
    const node = await b.evaluate(() => window.eventsSeen.trees[0][0])
    assert.equal(node.id, id)
    assert.deepEqual(node.children, [child])
  })
  await writeFixture(t, browser, 'session-events', { kind: 'partial-session-events', checks: evidence.finish() })
})
