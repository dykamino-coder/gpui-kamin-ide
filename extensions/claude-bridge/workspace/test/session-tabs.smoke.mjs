//! Настоящая геометрия полосы и перенос через несколько экранов в Chromium.
import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { previewFixture } from './fixtures/preview-fixture.mjs'
import { waitForHost } from './fixtures/host-read.mjs'

test('session strip reveals a distant choice, scrolls during drag and protects a sleeping pin', { timeout: 120000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 } })
  page.setDefaultTimeout(15000)
  await fixture.openPage(page)
  const strip = page.getByRole('tablist', { name: 'Open sessions', exact: true })
  const size = 18
  for (let n = 1; n <= size; n++) {
    await page.getByRole('button', { name: n === 1 ? 'No folder session' : 'New session', exact: true }).click()
    await waitForHost(page, 15000, async count => {
      const tabs = await window.kaminBridge.listTabs()
      return tabs.length === count && tabs.every(tab => tab.conversationId)
    }, n)
    await strip.locator(`[aria-selected=true][aria-posinset="${n}"][aria-setsize="${n}"]`).waitFor()
  }
  const last = strip.locator(`[aria-posinset="${size}"]`)
  const first = strip.locator('[aria-posinset="1"]')
  const inView = async tab => {
    await page.waitForFunction(position => {
      const el = document.querySelector(`.ws-session-tab[aria-posinset="${position}"]`)
      if (!el) return false
      const rect = el.getBoundingClientRect()
      const view = el.closest('[role=tablist]').getBoundingClientRect()
      return rect.width > 0 && rect.left >= view.left - 1 && rect.right <= view.right + 1
    }, await tab.getAttribute('aria-posinset'))
  }
  await inView(last)
  assert.ok(await strip.getByRole('tab').count() < size)
  assert.equal(await strip.locator('[tabindex="0"]').count(), 1)
  const active = await last.getAttribute('data-tab-id')
  await last.click()
  await last.press('Home')
  await inView(first)
  assert.equal(await first.evaluate(el => el === document.activeElement), true)
  assert.equal(await strip.locator('[aria-selected=true]').getAttribute('data-tab-id'), active)
  const id = await first.getAttribute('data-tab-id')
  const from = await first.boundingBox()
  const view = await strip.boundingBox()
  const y = from.y + from.height / 2
  const edge = view.x + view.width - 5
  await page.mouse.move(from.x + from.width / 2, y)
  await page.mouse.down()
  try {
    await page.mouse.move(edge, y, { steps: 12 })
    await page.waitForFunction(() => {
      const el = document.querySelector('.ws-session-tabs')
      return el && el.scrollLeft + el.clientWidth >= el.scrollWidth - 1
    })
    await page.mouse.move(edge - 1, y)
  } finally {
    await page.mouse.up()
  }
  await strip.locator(`[aria-posinset="${size}"][data-tab-id="${id}"]`).waitFor()
  await inView(last)
  await last.locator('.ws-pin').click()
  await waitForHost(page, 15000, async key => (await window.kaminBridge.restoreTabsState()).some(t => t.id === key && t.pinned), id)
  await last.getByRole('button', { name: 'Disconnect (the pinned tab stays)', exact: true }).click()
  await waitForHost(page, 15000, async n => (await window.kaminBridge.listTabs()).length === n - 1, size)
  await strip.locator('[aria-selected=true]').press('Home')
  const sleeping = strip.locator('.sleeping')
  await inView(sleeping)
  for (const open of [() => sleeping.click({ button: 'right' }), () => sleeping.press('Shift+F10')]) {
    await open()
    await page.getByRole('menuitem', { name: 'Unpin and close tab', exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await page.getByRole('menu', { name: 'Session', exact: true }).waitFor({ state: 'hidden' })
    assert.equal(await sleeping.count(), 1)
  }
})
