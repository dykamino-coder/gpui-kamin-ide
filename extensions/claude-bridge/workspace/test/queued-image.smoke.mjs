import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { previewFixture } from './fixtures/preview-fixture.mjs'
import { firstConversation } from './fixtures/host-read.mjs'

import { openFilePicker } from '../acceptance/attachments-settings.mjs'

for (let run = 1; run <= 12; run++) test(run + ' image-only send in a busy session survives restart and identical submissions keep their own receipts', { timeout: 60000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  async function open(fresh) {
    const page = await browser.newPage()
    page.setDefaultTimeout(8000)
    await fixture.openPage(page)
    if (fresh) await page.getByRole('button', { name: 'No folder session', exact: true }).click()
    const tab = await firstConversation(page, 10000)
    await fixture.waitForPeer(tab.conversationId)
    fixture.send(tab.conversationId, { type: 'jsonl:status', status: 'watching', replayComplete: true })
    return { page, tab }
  }
  const { page, tab } = await open(true)
  const send = frame => fixture.send(tab.conversationId, { sessionId: tab.conversationId, ...frame })
  send({ type: 'session:activity', isWorking: true, hookDriven: true, promptReady: false, rawTitle: 'Working' })
  await page.waitForFunction(() => window.bridgeCmd.state().working)
  const png = await page.evaluate(() => document.createElement('canvas').toDataURL())
  await openFilePicker(page)
  await page.getByLabel('Attachments', { exact: true }).setInputFiles({
    name: 'Тест очереди.png', mimeType: 'image/png', buffer: Buffer.from(png.split(',')[1], 'base64'),
  })
  await page.getByRole('button', { name: 'Upload', exact: true }).click()
  await page.locator('.attachment-item .chat-image-thumb').waitFor()
  await page.locator('[data-workspace-draft="saved"]').waitFor()
  const input = page.locator('#prompt-input')
  assert.equal(await input.inputValue(), '')
  await input.press('Enter')
  const image = await fixture.wait(f => f.type === 'session:submitText')
  assert.match(image.data, /Тест очереди\.png/)
  const receipt = (id, state, uuid) => send({ type: 'session:submission', id, state, uuid, cancelable: state === 'queued' })
  const badge = (view, id, state) => view.locator(`[data-submission-id="${id}"][data-state="${state}"]`)
  receipt(image.submissionId, 'queued')
  await badge(page, image.submissionId, 'queued').waitFor()
  const thumb = view => view.locator('.jsonl-entry-user .chat-image-thumb')
  await thumb(page).waitFor()
  await page.close()
  await fixture.restart()
  const { page: view, tab: restored } = await open(false)
  assert.equal(restored.conversationId, tab.conversationId)
  await thumb(view).click()
  const modal = view.locator('dialog[open] img')
  await modal.evaluate(img => img.decode())
  assert.ok(await modal.getAttribute('src') === png, 'restored client image bytes')
  await view.keyboard.press('Escape')
  const row = (uuid, _ord, content, extra = {}) => ({ type: 'user', uuid, _ord, ...extra, message: { role: 'user', content } })
  receipt(image.submissionId, 'read', 'image-u')
  send({ type: 'jsonl:entries', entries: [row('image-u', 1, image.data)] })
  const text = 'Same queued message'
  for (const id of ['first', 'second']) {
    await view.evaluate(({ tabId, text, id }) => window.kaminBridge.submitText(tabId, text, id), { tabId: restored.id, text, id })
    await fixture.wait(f => f.type === 'session:submitText' && f.submissionId === id)
    receipt(id, 'queued')
    await badge(view, id, 'queued').waitFor()
  }
  send({ type: 'jsonl:entries', entries: [row('side', 2, text, { isSidechain: true, agentId: 'worker' })] })
  receipt('first', 'read', 'one')
  send({ type: 'jsonl:entries', entries: [row('one', 3, text)] })
  await view.waitForFunction(id => window.__jsonlEntries?.[id]?.some(e => e.uuid === 'one'), restored.id)
  await badge(view, 'second', 'queued').waitFor()
  await view.evaluate(() => {
    const el = document.querySelector('.chat-panel'), log = window.__trace = []
    const d = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')
    const at = (what, extra) => log.push([Math.round(performance.now() * 10) / 10, what, Math.round(d.get.call(el)), el.scrollHeight, el.clientHeight, extra ?? ''].join(' '))
    Object.defineProperty(el, 'scrollTop', { configurable: true, get() { return d.get.call(this) }, set(v) { at('before-write', v); d.set.call(this, v); at('write', v) } })
    el.addEventListener('wheel', e => at('wheel', e.deltaY), { passive: true, capture: true })
    el.addEventListener('scroll', () => at('scroll'), { capture: true })
    new MutationObserver(m => at('mutation', m.length + ':' + (m[0].target.className ?? m[0].target.nodeName))).observe(el, { childList: true, subtree: true, characterData: true })
    at('start', document.elementFromPoint(180, 300)?.className)
  })
  receipt('second', 'read', 'two')
  send({ type: 'jsonl:entries', entries: [row('two', 4, text)] })
  await view.waitForFunction(id => window.__jsonlEntries?.[id]?.some(e => e.uuid === 'two'), restored.id)
  await badge(view, 'second', 'queued').waitFor({ state: 'detached' })
  await view.waitForFunction(() => document.querySelectorAll('.jsonl-entry-user').length === 3)
  assert.equal(await view.locator('.jsonl-entry-user').filter({ hasText: text }).count(), 2)
  // Pinning the last prompt can put the first one above the scrolling panel.
  // Bring the row into the viewport before looking for its lazy thumbnail.
  const panel = view.locator('.chat-panel')
  await panel.hover()
  // The view still glides to the new row. A wheel during a step of that motion
  // is added to it and ends the same few pixels short of the start.
  await view.waitForFunction(() => {
    const el = document.querySelector('.chat-panel')
    return el.scrollHeight - el.clientHeight - el.scrollTop < 1
  })
  await view.mouse.wheel(0, -10000)
  await view.waitForFunction(() => document.querySelector('.chat-panel').scrollTop < 2, null, { timeout: 3000 }).catch(() => {})
  const trace = await view.evaluate(() => [document.querySelector('.chat-panel').scrollTop, ...window.__trace])
  console.log('TRACE ' + run + ' ' + (trace[0] < 2 ? 'ok' : 'LOST') + '\n' + trace.slice(-60).join('\n'))
  assert.ok(trace[0] < 2, 'wheel lost')
  await thumb(view).click()
  await modal.evaluate(img => img.decode())
  assert.ok(await modal.getAttribute('src') === png, 'committed image bytes')
  assert.equal(await thumb(view).count(), 1)
  assert.equal(fixture.receivedFrames().filter(f => f.type === 'session:submitText' && f.submissionId === image.submissionId).length, 1)
})
