import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixtureEvidence, writeFixture } from '../acceptance/fixture-evidence.mjs'
import { chromium } from 'playwright'
import { previewFixture } from './fixtures/preview-fixture.mjs'
import { firstConversation } from './fixtures/host-read.mjs'

test('MessageDisplay changes the current page only, never a stored or replayed answer', { timeout: 60000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(12000)
  await fixture.openPage(page)
  await page.getByRole('button', { name: 'No folder session', exact: true }).click()
  const { id, conversationId } = await firstConversation(page, 12000)
  const send = frame => fixture.send(conversationId, { sessionId: conversationId, ...frame })
  const row = { type: 'assistant', engine: 'codex', uuid: 'display-record', timestamp: '2026-11-10T00:00:00Z',
    message: { id: 'reply', role: 'assistant', content: [{ type: 'text', text: 'Stored reply' }] } }
  send({ type: 'jsonl:status', status: 'watching', replayComplete: true })
  send({ type: 'jsonl:entries', entries: [row] })
  const chat = page.locator('.jsonl-entry-assistant')
  await chat.getByText('Stored reply', { exact: true }).waitFor()
  await page.evaluate(() => {
    window.receivedDisplay = []
    window.kaminBridge.onMessageDisplay((...args) => window.receivedDisplay.push(args))
  })
  send({ type: 'jsonl:display', sessionId: 'wrong-session', messageId: row.uuid, displayContent: 'Wrong session' })
  send({ type: 'jsonl:display', messageId: row.uuid, displayContent: 'On screen only' })
  await chat.getByText('On screen only', { exact: true }).waitFor()
  const evidence = fixtureEvidence('message-display', {
    display: { ids: ['api:onMessageDisplay', 'event:jsonl-display'],
      assertion: 'Only the matching session updates the current view. Stored content survives reload unchanged.' },
  })
  await evidence.prove('display', async () => {
    assert.deepEqual(await page.evaluate(() => window.receivedDisplay), [[id, row.uuid, 'On screen only']])
    assert.equal(await chat.getByText('Stored reply', { exact: true }).count(), 0)
    const original = await page.evaluate(id => window.__jsonlEntries[id].find(e => e.uuid === 'display-record'), id)
    assert.equal(original.message.content[0].text, 'Stored reply')
    await page.reload()
    await chat.getByText('Stored reply', { exact: true }).waitFor()
    assert.equal(await chat.getByText('On screen only', { exact: true }).count(), 0)
  })
  await writeFixture(t, browser, 'message-display', { checks: evidence.finish() })
})
