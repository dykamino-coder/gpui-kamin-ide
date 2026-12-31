// A connector asks the person during a chat's tool call. Its form stands in the
// chat that called it, and a chat that waits for the person says so everywhere.
import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { browserMcp } from './fixtures/browser-mcp.mjs'
import { firstConversation, waitForHost } from './fixtures/host-read.mjs'
import { previewFixture } from './fixtures/preview-fixture.mjs'

const requestedSchema = { type: 'object', properties: { berth: { type: 'string', title: 'Berth' } } }

test("a connector's form waits in the chat that called it, with one mark in the list and on the tab", { timeout: 45000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch()
  const cleanup = new AsyncDisposableStack()
  t.after(() => cleanup.disposeAsync())
  cleanup.defer(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  page.setDefaultTimeout(6000)
  const answers = new Map()
  const peer = await browserMcp(cleanup, fixture.root, 'berths', (frame, res) => {
    if (!frame.method) {
      res.writeHead(202)
      res.end()
      answers.get(frame.id)(frame.result)
      return true
    }
    if (frame.method !== 'tools/call') return false
    const event = data => res.write('data: ' + JSON.stringify({ jsonrpc: '2.0', ...data }) + '\n\n')
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const id = `ask-${frame.id}`
    answers.set(id, result => {
      event({ id: frame.id, result: { content: [{ type: 'text', text: JSON.stringify(result) }] } })
      res.end()
    })
    event({ id, method: 'elicitation/create', params: { message: `Which berth for ${frame.params.arguments.nonce}?`, requestedSchema } })
    return true
  })

  await fixture.openPage(page)
  await page.getByRole('button', { name: 'No folder session', exact: true }).click()
  const first = await firstConversation(page, 6000)
  await fixture.waitForPeer(first.conversationId)
  await page.evaluate(() => window.kaminBridge.createTab({}))
  const second = await waitForHost(page, 6000, async id => {
    const active = await window.kaminBridge.getActiveTab()
    return active !== id && (await window.kaminBridge.listTabs()).find(tab => tab.id === active && tab.conversationId)
  }, first.id)
  await fixture.waitForPeer(second.conversationId)
  const server = await page.evaluate(url => window.kaminBridge.addMcpServer({ name: 'zel', type: 'http', url, enabled: true }), peer.url)
  await waitForHost(page, 6000, async id => (await window.kaminBridge.getMcpServers()).some(s => s.id === id && s.status === 'connected'), server.id)

  const form = nonce => page.locator('.widget-message').filter({ hasText: `Which berth for ${nonce}?` })
  const notice = nonce => page.locator('.browser-notice').filter({ hasText: `Which berth for ${nonce}?` })
  const inList = page.locator('.ws-session-row').getByRole('img', { name: 'Waiting for you' })
  const onTab = page.locator('.ws-session-tab').getByRole('img', { name: 'Waiting for you' })
  const show = id => page.evaluate(tab => window.kaminBridge.switchTab(tab), id)
  const buttons = () => page.locator('.widget-message').locator('xpath=ancestor::*[.//button][1]').getByRole('button').allTextContents()
  const call = (chat, nonce) => fixture.callTool('fixture_record', { nonce }, chat.conversationId)

  // The chat in front did not ask: nothing of the form is in it.
  const behind = call(first, 'first')
  await notice('first').waitFor()
  await inList.waitFor()
  await onTab.waitFor()
  assert.equal(await form('first').count(), 0)
  assert.equal(await page.locator(`.ws-session-tab[data-tab-id="${first.id}"]`).getByRole('img', { name: 'Waiting for you' }).count(), 1)
  const look = mark => mark.evaluate(node => { const { width, height, backgroundColor } = getComputedStyle(node); return [width, height, backgroundColor] })
  assert.deepEqual(await look(onTab), await look(inList))
  if (process.env.EXTENSION_CARD_SHOTS) await page.screenshot({ path: `${process.env.EXTENSION_CARD_SHOTS}/connector-form-other.png` })

  // The chat in front calls the same connector meanwhile: its own form only.
  const front = call(second, 'second')
  await form('second').waitFor()
  assert.equal(await form('first').count(), 0)
  assert.deepEqual((await buttons()).map(text => text.trim()), ['Submit', 'Cancel'])
  assert.equal(await page.getByText('MCP: zel', { exact: true }).count(), 1)

  await show(first.id)
  await form('first').waitFor()
  await notice('first').waitFor({ state: 'hidden' })
  assert.equal(await form('second').count(), 0)
  if (process.env.EXTENSION_CARD_SHOTS) await page.screenshot({ path: `${process.env.EXTENSION_CARD_SHOTS}/connector-form-own.png` })
  await page.getByPlaceholder('Berth', { exact: true }).fill('B7')
  await page.getByRole('button', { name: 'Submit', exact: true }).click()
  assert.match(JSON.stringify(await behind), /B7/)
  await form('first').waitFor({ state: 'hidden' })

  await page.waitForFunction(() => document.querySelectorAll('.ws-session-row [aria-label="Waiting for you"]').length === 1)
  // The second chat still waits, and says so until its form is answered.
  await inList.waitFor()
  await onTab.waitFor()
  await show(second.id)
  await form('second').waitFor()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  assert.match(JSON.stringify(await front), /cancel/)
  await show(first.id)
  await onTab.waitFor({ state: 'hidden' })
  await inList.waitFor({ state: 'hidden' })
})
