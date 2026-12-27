import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { previewFixture } from './fixtures/preview-fixture.mjs'

import { fixtureEvidence, writeFixture } from '../acceptance/fixture-evidence.mjs'

// Synthetic upstream; real shared BridgeHost, authenticated WS and production UI.
test('Escape restores fallback text once and host dismissal reaches other and reopened pages', { timeout: 60000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  await context.addInitScript(() => {
    window.queueReceipts = []
    const Socket = window.WebSocket
    window.WebSocket = class extends Socket {
      constructor(...args) {
        super(...args)
        this.addEventListener('message', event => {
          const message = JSON.parse(event.data)
          for (const frame of message.kind === 'pack' ? message.frames : [message])
            if (frame.channel === 'session:submission') window.queueReceipts.push(frame.args[1])
        })
      }
    }
  })
  async function open() {
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    await fixture.openPage(page)
    return page
  }
  const a = await open()
  await a.getByRole('button', { name: 'No folder session', exact: true }).click()
  let tab
  const deadline = Date.now() + 15000
  while (!(tab = (await a.evaluate(() => window.kaminBridge.listTabs()))[0])?.conversationId) {
    assert.ok(Date.now() < deadline, 'Shared host session identity timed out')
    await sleep(50)
  }
  const b = await open()
  const queue = page => page.locator('.widget-card').filter({ has: page.getByText('Message Queue', { exact: true }) })
  const text = 'Вернуть в черновик 📎 '.repeat(310) + 'конец'
  const file = { name: 'queued.txt', ext: 'txt', path: '/workspace/queued.txt' }
  const original = { text, attachments: [file] }
  const evidence = fixtureEvidence('queue-dismiss', {
    send: { ids: ['api:submitText', 'send:pty-submit-text', 'route:pty-submit-text', 'api:onSubmission',
      'event:session:submission', 'route:session:submission', 'api:submissionDraft', 'invoke:submission:draft'],
      assertion: 'A second page receives the fallback receipt and retrieves the complete original Unicode draft with attachment by id.' },
    stop: { ids: ['api:interruptSession', 'send:session:interrupt'],
      assertion: 'Stop forwards the interrupt and keeps the pending queue visible in both pages.' },
    restore: { ids: ['api:escapeSession', 'send:session:escape'],
      assertion: 'Escape restores once across two pages, a repeated request, duplicate receipt and reopen.' },
    resolve: { ids: ['api:resolveKeptRefusal', 'invoke:submission:resolve-kept'],
      assertion: 'Putting it back stays retryable at the attachment limit. A successful retry or discard resolves both views once.' },
    claim: { ids: ['api:claimRefusalRestores', 'invoke:submission:claim-restores'],
      assertion: 'A rejected message that exceeds the combined attachment limit remains recoverable once without changing the saved draft.' },
    reuse: { ids: ['route:tab:closed'],
      assertion: 'After closing a tab, another chat with the same tab and submission IDs restores the new refusal once before typed text.' },
    action: { ids: ['api:submissionAction', 'send:submission-action'],
      assertion: 'Dismiss for an uncertain send reaches the correct upstream message.' },
  })
  await b.evaluate(tabId => {
    window.observed = []
    window.kaminBridge.onSubmission((id, update) => { if (id === tabId) window.observed.push(update) })
  }, tab.id)
  const fallback = { type: 'session:submission', id: 'escape-restored', state: 'fallback', cancelable: false }
  await evidence.prove('send', async () => {
    await a.evaluate(({ id, original }) => window.kaminBridge.submitText(id,
      original.text + '\n' + original.attachments[0].path, 'escape-restored', original), { id: tab.id, original })
    await fixture.wait(frame => frame.type === 'session:submitText' && frame.submissionId === 'escape-restored')
    fixture.send(tab.conversationId, fallback)
    await Promise.all([queue(a).waitFor(), queue(b).waitFor()])
    await b.waitForFunction(() => window.observed.some(row => row.id === 'escape-restored' && row.state === 'fallback'))
    assert.deepEqual(await b.evaluate(id => window.kaminBridge.submissionDraft(id, 'escape-restored'), tab.id), original)
  })
  await evidence.prove('stop', async () => {
    // Stop is deliberately distinct: it interrupts without restoring queue text.
    await a.evaluate(id => window.kaminBridge.interruptSession(id), tab.id)
    await fixture.wait(frame => frame.type === 'session:interrupt')
    assert.equal(await queue(a).count(), 1)
    assert.equal(await queue(b).count(), 1)
  })
  await evidence.prove('restore', async () => {
    await a.locator('#prompt-input').focus()
    await a.locator('#prompt-input').press('Escape')
    await b.waitForFunction(() => window.queueReceipts.some(row => row.id === 'escape-restored' && row.fallbackQueue?.dismissed))
    await Promise.all([queue(a).waitFor({ state: 'hidden' }), queue(b).waitFor({ state: 'hidden' })])
    await fixture.wait(frame => frame.type === 'session:interrupt' && frame.returnQueue === true)
    await b.evaluate(id => window.kaminBridge.escapeSession(id, ['escape-restored'], 'restore'), tab.id)
    await a.waitForFunction(expected => document.querySelector('#prompt-input')?.value === expected, text)
    await b.waitForFunction(expected => document.querySelector('#prompt-input')?.value === expected, text)
    await a.locator('[data-workspace-draft="saved"]').waitFor()
    await b.locator('[data-workspace-draft="saved"]').waitFor()
    await Promise.all([a.close(), b.close()])
    fixture.send(tab.conversationId, fallback) // Duplicate receipt with zero pages.
    const reopened = await open()
    await reopened.waitForFunction(() => window.queueReceipts.some(row => row.id === 'escape-restored' && row.fallbackQueue?.dismissed))
    assert.equal(await queue(reopened).count(), 0)
    await reopened.waitForFunction(expected => document.querySelector('#prompt-input')?.value === expected, text)
    await reopened.locator('[data-workspace-draft="saved"]').waitFor()
    const receipt = await reopened.evaluate(() => window.queueReceipts.find(row => row.id === 'escape-restored' && row.fallbackQueue?.dismissed))
    assert.equal(receipt.state, 'fallback', 'Host dismissal never claims CLI delivery was cancelled')
    assert.notEqual(receipt.fallbackQueue.consumed, true)
    const saved = await reopened.evaluate(id => window.kaminBridge.invoke('workspace:draft:get', id), tab.id)
    assert.deepEqual(saved.value, original)
  })
  await evidence.prove('action', async () => {
    const page = await open()
    await page.evaluate(id => window.kaminBridge.submitText(id, 'Another message', 'action-test'), tab.id)
    await fixture.wait(frame => frame.type === 'session:submitText' && frame.submissionId === 'action-test')
    fixture.send(tab.conversationId, { type: 'session:submission', id: 'action-test', state: 'uncertain' })
    await page.waitForFunction(() => window.queueReceipts.some(row => row.id === 'action-test' && row.state === 'uncertain'))
    await page.evaluate(id => window.kaminBridge.submissionAction(id, 'action-test', 'dismiss'), tab.id)
    await fixture.wait(frame => frame.type === 'session:submission-action' && frame.id === 'action-test' && frame.action === 'dismiss')
  })
  const page = await open()
  const other = await open()
  const draft = { text: 'Keep all files', attachments: Array.from({ length: 32 }, (_, i) =>
    ({ name: i + '.txt', path: '/workspace/' + i + '.txt', ext: 'txt' })) }
  async function reject(key) {
    await page.evaluate(({ id, draft, key }) => window.kaminBridge.submitText(id, draft.text, key, draft), { id: tab.id, draft, key })
    await fixture.wait(frame => frame.type === 'session:submitText' && frame.submissionId === key)
    fixture.send(tab.conversationId, { type: 'session:submission', id: key, state: 'cancelled', rejected: true })
    await other.waitForFunction(key => window.queueReceipts.some(row => row.id === key && row.kept), key)
  }
  const stored = () => page.evaluate(id => window.kaminBridge.invoke('workspace:draft:get', id), tab.id)
  await evidence.prove('resolve', async () => {
    const button = view => view.getByRole('button', { name: 'Put it back in front', exact: true })
    const hidden = () => Promise.all([page, other].map(view => button(view).waitFor({ state: 'hidden' })))
    await reject('discard')
    await button(other).waitFor()
    await page.getByRole('button', { name: 'Discard it', exact: true }).click()
    await hidden()
    assert.deepEqual((await stored()).value, original)
    await reject('retry')
    await other.reload()
    await button(other).waitFor()
    await button(page).click()
    await page.getByText(/Could not confirm recovery/).waitFor()
    const before = await stored()
    assert.deepEqual(before.value, original)
    const clear = await page.evaluate(({ id, rev }) => window.kaminBridge.invoke('workspace:draft:update',
      id, rev, { text: 'next', attachments: [] }), { id: tab.id, rev: before.revision })
    assert.equal(clear.accepted, true)
    await button(other).click()
    await hidden()
    assert.equal(await page.evaluate(id => window.kaminBridge.resolveKeptRefusal(id, 'retry', 'restore'), tab.id), 'missing')
    const after = await stored()
    assert.deepEqual(after.value, { ...draft, text: draft.text + '\nnext' })
    await page.evaluate(({ id, rev, original }) => window.kaminBridge.invoke('workspace:draft:update',
      id, rev, original), { id: tab.id, rev: after.revision, original })
  })
  await evidence.prove('claim', async () => {
    await reject('kept')
    const claim = () => page.evaluate(id => window.kaminBridge.claimRefusalRestores(id, ['kept']), tab.id)
    assert.deepEqual(await claim(), [{ id: 'kept', draft, unrestored: [] }])
    assert.deepEqual(await claim(), [])
    const saved = await page.evaluate(id => window.kaminBridge.invoke('workspace:draft:get', id), tab.id)
    assert.deepEqual(saved.value, original)
  })
  await evidence.prove('reuse', async () => {
    await page.evaluate(id => window.kaminBridge.closeTab(id), tab.id)
    async function until(read, ok) {
      const deadline = Date.now() + 5000
      for (;;) {
        const value = await read()
        if (ok(value)) return value
        assert.ok(Date.now() < deadline, 'Host state did not converge after tab reuse')
        await sleep(25)
      }
    }
    await until(() => other.evaluate(() => window.kaminBridge.listTabs()), tabs => !tabs.some(t => t.id === tab.id))
    const created = await page.evaluate(async tabId => {
      const b = window.kaminBridge
      return b.createTab({ ...await b.getConfig(), tabId })
    }, tab.id)
    assert.equal(created, tab.id)
    const next = await until(() => page.evaluate(async id =>
      (await window.kaminBridge.listTabs()).find(t => t.id === id), created), t => !!t?.conversationId)
    assert.notEqual(next.conversationId, tab.conversationId)
    const seed = { text: draft.text + '\nsecond chat', attachments: [] }
    const initial = await stored()
    assert.ok((await page.evaluate(({ id, rev, seed }) => window.kaminBridge.invoke('workspace:draft:update',
      id, rev, seed), { id: created, rev: initial.revision, seed })).accepted)
    const start = fixture.receivedFrames().length
    await page.evaluate(id => window.kaminBridge.submitText(id, 'fresh', 'retry', { text: 'fresh', attachments: [] }), created)
    await fixture.wait((frame, i) => i >= start && frame.type === 'session:submitText' && frame.submissionId === 'retry')
    const rejected = { type: 'session:submission', id: 'retry', state: 'cancelled', rejected: true }
    fixture.send(next.conversationId, rejected)
    fixture.send(next.conversationId, rejected)
    for (const view of [page, other]) {
      const result = await until(() => view.evaluate(id => window.kaminBridge.invoke('workspace:draft:get', id), created),
        state => state.revision > initial.revision + 1)
      assert.deepEqual(result.value, { ...seed, text: 'fresh\n' + seed.text })
    }
    assert.equal((await stored()).revision, initial.revision + 2)
  })
  await writeFixture(t, browser, 'queue-dismiss', { kind: 'partial-queue', checks: evidence.finish() })
})
