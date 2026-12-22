import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { fixtureEvidence, writeFixture } from '../acceptance/fixture-evidence.mjs'
import { chromium } from 'playwright'
import { previewFixture } from './fixtures/preview-fixture.mjs'

// A second client controls a chat already open in the bundled UI. Only the
// upstream server is simulated. Exercise the actual host and both sockets.
async function setup(t) {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  const entry = fileURLToPath(new URL('../../packages/browser-client/src/index.ts', import.meta.url))
  const sdk = await build({ entryPoints: [entry], bundle: true, write: false, platform: 'browser', format: 'esm' })
  await page.route('**/engine-sdk.js', route => route.fulfill({ body: sdk.outputFiles[0].text, contentType: 'text/javascript' }))
  await fixture.openPage(page)
  await page.getByRole('button', { name: 'No folder session', exact: true }).click()
  await fixture.wait(f => f.type === 'session:create')
  const sessionId = '00000000-0000-4000-8000-000000000001'
  const send = frame => fixture.send(sessionId, frame)
  send({ type: 'session:started', sessionId, engine: 'claude', model: 'claude-sonnet-5-6' })
  const tab = await page.evaluate(async () => {
    const { createBridgeClient } = await import('/engine-sdk.js')
    const client = window.sdk = createBridgeClient()
    await client.connect()
    const log = window.switchLog = []
    client.onEngineModels((id, data) => log.push([id, 'catalog', data.engine, data.models[0]?.model]))
    client.onEngineSwitchProgress((id, data) => log.push([id, 'progress', data.step]))
    client.onSessionRestarted((id, data) => log.push([id, 'result', data.engine ?? data.engineNotice ?? data.effort]))
    return (await window.kaminBridge.listTabs())[0].id
  })
  return { fixture, browser, page, send, tab, sessionId }
}

test('browser SDK and the workspace page share draft revisions and queue receipts', { timeout: 30000 }, async t => {
  const { fixture, browser, page, send, tab } = await setup(t)
  const text = 'SDK queue sample'
  const saved = await page.evaluate(async ({ tab, text }) => {
    const client = window.sdk
    const receipts = window.receipts = []
    client.onSubmission((id, update) => {
      if (id === tab && update.id === 'test-queue') receipts.push(update)
    })
    const initial = await client.getWorkspaceDraft(tab)
    const next = await client.updateWorkspaceDraft(tab, initial.revision, { text, attachments: [] })
    const conflict = await client.updateWorkspaceDraft(tab, initial.revision, { text: 'stale', attachments: [] })
    return [next.accepted, conflict.accepted, (await client.getWorkspaceDraft(tab)).value.text]
  }, { tab, text })
  const evidence = fixtureEvidence('sdk-engines', {
    revisions: { ids: ['api:getWorkspaceDraft', 'api:updateWorkspaceDraft'],
      assertion: 'The SDK accepts the current draft revision, rejects a stale write and the page sees the same text.' },
  })
  await evidence.prove('revisions', async () => {
    assert.deepEqual(saved, [true, false, text])
    await page.waitForFunction(value => document.querySelector('#prompt-input')?.value === value, text)
  })
  send({ type: 'session:submission', id: '', capable: true, retryable: false })
  await page.evaluate(({ tab, text }) => window.sdk.submitPrompt(tab, text, 'test-queue', { text, attachments: [] }), { tab, text })
  const prompt = await fixture.wait(f => f.type === 'session:submitText' && f.submissionId === 'test-queue')
  assert.ok(prompt.data.includes(text))
  send({ type: 'session:submission', id: 'test-queue', text, state: 'queued', actions: ['cancel'], cancelable: true })
  await page.waitForFunction(() => window.receipts.some(r => r.state === 'queued' && r.actions?.includes('cancel')))
  await page.evaluate(tab => window.sdk.submissionAction(tab, 'test-queue', 'cancel'), tab)
  const action = await fixture.wait(f => f.type === 'session:submission-action' && f.id === 'test-queue')
  assert.equal(action.action, 'cancel')
  send({ type: 'session:submission', id: 'test-queue', text, state: 'cancelled', actions: [] })
  await page.waitForFunction(() => window.receipts.at(-1)?.state === 'cancelled')
  await writeFixture(t, browser, 'sdk-drafts', { checks: evidence.finish() })
  await page.evaluate(() => window.sdk.disconnect())
})

test('browser SDK keeps one tab through engine changes, effort updates and refusal', { timeout: 30000 }, async t => {
  const { fixture, browser, page, send, tab, sessionId } = await setup(t)
  const observed = (...args) => page.waitForFunction(expected =>
    window.switchLog.some(row => JSON.stringify(row) === JSON.stringify(expected)), [tab, ...args])
  const command = async (fn, args, type) => {
    const start = fixture.receivedFrames().length
    await page.evaluate(fn, { tab, ...args })
    return fixture.wait((f, i) => i >= start && f.type === type)
  }
  for (const [engine, model, effort] of [
    ['codex', 'gpt-6.3-astra', 'medium'],
    ['antigravity', 'gemini-4-hydrogen-medium', 'high'],
    ['claude', 'claude-opus-5-6', 'low'],
  ]) {
    const request = await command(({ tab, engine }) => window.sdk.requestEngineModels(tab, engine), { engine }, 'engine:models')
    assert.equal(request.engine, engine)
    send({ type: 'engine:models', engine, models: [{ id: model, model, displayName: model, reasoningEfforts: [] }] })
    await observed('catalog', engine, model)
    const pick = await command(({ tab, engine, model }) => window.sdk.setModel(tab, model, engine), { engine, model }, 'session:switch-engine')
    assert.deepEqual([pick.engine, pick.model, pick.keepHistory], [engine, model, true])
    send({ type: 'session:engine-switch-progress', step: 'handover' })
    send({ type: 'session:restarted', sessionId, engine, model, historyKept: true })
    await observed('result', engine)
    const setting = await command(({ tab, effort }) => window.sdk.setEffort(tab, effort), { effort }, 'session:change-effort')
    assert.equal(setting.effort, effort)
    send({ type: 'session:model-changed', sessionId, model, effort, inPlace: true })
    await observed('result', effort)
  }
  await command(({ tab }) => window.sdk.setModel(tab, 'gpt-6.3-astra', 'codex'), {}, 'session:switch-engine')
  send({ type: 'session:engine-switch-failed', error: 'fixture refusal' })
  await observed('result', 'Could not switch the agent: fixture refusal')
  const progress = await page.evaluate(() => window.switchLog.filter(row => row[1] === 'progress'))
  const evidence = fixtureEvidence('sdk-engines', {
    progress: { ids: ['api:onEngineSwitchProgress', 'event:engine-switch-progress'],
      assertion: 'The SDK receives one handover step per engine change on its original tab.' },
  })
  await evidence.prove('progress', async () => {
    assert.deepEqual(progress, Array(3).fill([tab, 'progress', 'handover']))
  })
  assert.equal(await page.evaluate(id => window.kaminBridge.getTabModel(id), tab), 'claude-opus-5-6')
  await writeFixture(t, browser, 'sdk-progress', { checks: evidence.finish() })
  await page.evaluate(() => window.sdk.disconnect())
})
