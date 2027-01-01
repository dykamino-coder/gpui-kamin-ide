// The folder of a chat went away while its input held text. The draft opens in
// another chat, and what the person has to know stands in that chat: it covers
// nothing there, moves nothing when it comes, and is not said a second time.
import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { previewFixture } from './fixtures/preview-fixture.mjs'

const TEXT = 'Please check the prices in the shop before Monday'
const START = 'Not everything was opened again'
const place = (page, selector) => page.locator(selector).evaluate(element => {
  const { left, top, right, bottom } = element.getBoundingClientRect()
  return { left, top, right, bottom }
})
/** Where the words of an empty chat stand, in every frame since the page began. */
const watchEmpty = page => page.addInitScript(() => {
  window.__empty = new Set()
  const tick = () => {
    const words = [...document.querySelectorAll('#content-area *')].find(e => !e.children.length && e.textContent === 'No messages yet.')
    if (words?.getClientRects().length) window.__empty.add(Math.round(words.getBoundingClientRect().top))
    requestAnimationFrame(tick)
  }
  tick()
})

for (const [width, left] of [[1400, 'open'], [390, 'open'], [1400, 'behind another chat']]) {
  test(`a draft of a folder that is gone is told of in its chat: ${width} px, ${left}`, { timeout: 90000 }, async t => {
    const fixture = await previewFixture(t, { conversations: true, persistentAuth: true })
    const shop = fixture.root + '/customers/shop'
    fs.mkdirSync(shop, { recursive: true })
    const browser = await chromium.launch()
    t.after(() => browser.close())
    const context = await browser.newContext({ viewport: { width: 1400, height: 760 } })
    const first = await context.newPage()
    first.setDefaultTimeout(15000)
    await fixture.openPage(first)
    const chats = page => page.locator('.ws-session-tabs [data-tab-id]')
    await first.getByRole('button', { name: 'No folder session', exact: true }).click()
    await first.locator('#prompt-input').waitFor()
    await first.getByText('New session (folder…)').first().click()
    await first.getByLabel('Absolute container directory').fill(shop)
    await first.getByRole('button', { name: 'Select', exact: true }).click()
    await chats(first).nth(1).waitFor()
    await first.locator('#prompt-input').fill(TEXT)
    await first.locator('[data-workspace-draft="saved"]').waitFor()
    if (left !== 'open') {
      await chats(first).first().click()
      await first.waitForFunction(() => document.querySelector('#prompt-input')?.value === '')
    }
    await first.waitForTimeout(500)
    await first.close()
    fs.rmSync(shop, { recursive: true })
    await fixture.restart(true)

    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    await page.setViewportSize({ width, height: 760 })
    await watchEmpty(page)
    await fixture.openPage(page)
    const start = page.getByText(START).first()
    if (left !== 'open') {
      await start.waitFor()
      await chats(page).nth(1).click()
    }
    const notice = page.locator('[data-workspace-draft="notice"]')
    await notice.waitFor()
    assert.equal(await page.locator('#prompt-input').inputValue(), TEXT)
    assert.match(await notice.innerText(), /^The folder shop is gone\. This draft is now in /)
    assert.equal(await notice.locator('[data-tooltip]').first().getAttribute('data-tooltip'), shop)
    const [own, chat, name, input] = await Promise.all([place(page, '[data-workspace-draft="notice"]'), place(page, '[data-chat-column]'),
      place(page, '.session-title'), place(page, '.input-wrapper')])
    assert.ok(own.left >= chat.left && own.right <= chat.right, 'inside its chat')
    assert.ok(own.top >= name.bottom && own.bottom <= input.top, 'between the name of the chat and its input')
    assert.ok(Math.abs(own.left - input.left) <= 1 && Math.abs(own.right - input.right) <= 1, 'as wide as the input')
    if (left === 'open') {
      await page.waitForTimeout(1500)
      assert.equal(await start.count(), 0, 'the same is not said again')
      if (width > 840) assert.equal(await page.evaluate(() => window.__empty.size), 1, 'the page did not move')
    }
  })
}

test('a folder removed under an open chat is told of while the next message is written, and no longer once it is back', { timeout: 60000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const shop = fixture.root + '/shop'
  fs.mkdirSync(shop)
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1400, height: 760 } })
  page.setDefaultTimeout(15000)
  await fixture.openPage(page)
  await page.getByText('New session (folder…)').first().click()
  await page.getByLabel('Absolute container directory').fill(shop)
  await page.getByRole('button', { name: 'Select', exact: true }).click()
  await page.locator('#prompt-input').waitFor()
  const notice = page.locator('[data-folder-notice]')
  await page.waitForTimeout(500)
  assert.equal(await notice.count(), 0)
  fs.rmSync(shop, { recursive: true })
  await page.locator('#prompt-input').fill(TEXT)
  await notice.waitFor()
  assert.match(await notice.innerText(), /^The folder shop is gone\./)
  // Nothing is held back: the message goes.
  await page.keyboard.press('Enter')
  await fixture.wait(frame => frame.type === 'session:submitText' && frame.data.includes(TEXT))
  fs.mkdirSync(shop)
  await notice.waitFor({ state: 'detached' })
})
