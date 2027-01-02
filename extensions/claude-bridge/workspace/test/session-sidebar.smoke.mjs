//! Прокрученный список в Chromium при закрытии, возобновлении и удалении чата.
import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { previewFixture } from './fixtures/preview-fixture.mjs'
import { waitForHost } from './fixtures/host-read.mjs'

test('sidebar holds the pointed chat and returns focus after deleting history', { timeout: 150000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true, onDelete(req, res) {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true }))
  } })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
  page.setDefaultTimeout(15000)
  await fixture.openPage(page)
  const list = page.locator('.ws-projects')
  const header = list.locator('.ws-project-header')
  const count = 24
  let tabs
  for (let n = 1; n <= count; n++) {
    await page.getByRole('button', { name: n === 1 ? 'No folder session' : 'New session', exact: true }).click()
    tabs = await waitForHost(page, 15000, async total => {
      const all = await window.kaminBridge.listTabs()
      return all.length === total && all.every(tab => tab.conversationId) && all
    }, n)
  }
  const row = id => list.locator(`[data-conversation="${id}"]`)
  const first = tabs[0].conversationId
  const writerReady = () => page.waitForFunction(() => document.activeElement?.id === 'prompt-input')
  await row(tabs.at(-1).conversationId).locator('.ws-session-open').waitFor()
  await writerReady()
  const middle = row(tabs[13].conversationId)
  const button = middle.locator('.ws-session-open')
  await button.evaluate(el => el.scrollIntoView({ block: 'center' }))
  await button.hover()
  await button.focus()
  const top = (await middle.boundingBox()).y
  async function still(focused = true) {
    assert.ok(Math.abs((await middle.boundingBox()).y - top) <= 1)
    assert.equal(await button.evaluate(el => el.matches(':hover')), true)
    if (focused) assert.equal(await button.evaluate(el => el === document.activeElement), true)
  }
  await header.evaluate(el => el.click())
  await list.locator('[aria-expanded=true]').waitFor()
  await still()
  const close = async id => {
    await page.evaluate(key => window.kaminBridge.closeTab(key), id)
    await row(first).locator('.ws-row-delete').waitFor({ state: 'attached' })
  }
  await close(tabs[0].id)
  await still()
  await row(first).locator('.ws-session-open').evaluate(el => el.click())
  const resumed = await waitForHost(page, 15000, async id =>
    (await window.kaminBridge.listTabs()).find(tab => tab.conversationId === id), first)
  await list.locator(`.selected[data-conversation="${first}"]`).waitFor()
  assert.equal(await row(first).count(), 1)
  // Явный выбор чата передаёт клавиатуру в редактор, указатель остаётся на месте.
  await writerReady()
  await still(false)
  await close(resumed.id)
  await writerReady()
  const trash = row(first).locator('.ws-row-delete')
  await row(first).hover()
  await trash.click()
  const dialog = page.getByRole('dialog')
  await dialog.waitFor()
  assert.equal(await dialog.getByRole('button', { name: 'Cancel' }).evaluate(el => el === document.activeElement), true)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  assert.equal(await trash.evaluate(el => el === document.activeElement), true)
  await trash.click()
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
  await row(first).waitFor({ state: 'detached' })
  assert.equal(await list.locator('.ws-session-open').last().evaluate(el => el === document.activeElement), true)
  await waitForHost(page, 15000, async id =>
    !(await window.kaminBridge.getSavedSessions()).some(chat => chat.conversationId === id), first)
})
