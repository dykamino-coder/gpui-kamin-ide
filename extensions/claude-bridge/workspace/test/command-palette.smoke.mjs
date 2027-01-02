//! Геометрия палитры при 150 чатах и прокрутка под неподвижной мышью в Chromium.
import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { previewFixture } from './fixtures/preview-fixture.mjs'
import { waitForHost } from './fixtures/host-read.mjs'

test('all palette commands stay reachable by keyboard, wheel and search', { timeout: 240000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 } })
  page.setDefaultTimeout(15000)
  await fixture.openPage(page)
  await page.getByRole('button', { name: 'No folder session', exact: true }).click()
  await waitForHost(page, 15000, async () => (await window.kaminBridge.listTabs()).length === 1)
  await page.evaluate(async () => {
    const bridge = window.kaminBridge
    const config = await bridge.getConfig()
    for (let n = 1; n < 150; n++) await bridge.createTab({ ...config, cwd: '' })
  })
  await waitForHost(page, 30000, async () => (await window.kaminBridge.listTabs()).length === 150)
  await page.keyboard.press('Control+Shift+P')
  const dialog = page.getByRole('dialog', { name: 'Command palette' })
  const list = dialog.getByRole('listbox')
  const input = dialog.getByRole('combobox')
  const row = n => list.locator(`[aria-posinset="${n}"]`)
  const active = list.locator('[aria-selected=true]')
  const check = async n => {
    await list.locator(`[aria-selected=true][aria-posinset="${n}"][aria-setsize="165"]`).waitFor()
    return list.evaluate(view => {
      const box = view.getBoundingClientRect()
      const selected = view.querySelector('[aria-selected=true]')
      const rect = selected.getBoundingClientRect()
      const rows = [...view.querySelectorAll('[role=option]')]
      const field = document.activeElement
      if (field.getAttribute('aria-activedescendant') !== selected.id || rect.top < box.top - 1 || rect.bottom > box.bottom + 1)
        throw Error('Selection outside viewport or missing active descendant')
      if (rows.length > 20 || rows.some(el => el.getBoundingClientRect().height !== rect.height))
        throw Error('Unexpected row count or height')
      return [view.closest('[role=dialog]').getBoundingClientRect().height, box.height, rect.height, view.scrollHeight]
    })
  }

  const initial = await check(1)
  await row(4).hover()
  await check(4)
  for (let i = 4; i < 64; i++) await page.keyboard.press('ArrowDown')
  assert.deepEqual(await check(64), initial)
  await page.mouse.wheel(0, 10000)
  await row(165).waitFor()
  await page.waitForFunction(() => {
    const view = document.querySelector('#workspace-command-list')
    return view.scrollTop + view.clientHeight >= view.scrollHeight - 1
  })
  await row(165).hover()
  assert.deepEqual(await check(165), initial)
  assert.equal(await active.locator('.workspace-palette-id').innerText(), 'session.close')
  await page.keyboard.press('ArrowDown')
  assert.deepEqual(await check(1), initial)
  await page.keyboard.press('ArrowUp')
  assert.deepEqual(await check(165), initial)
  const target = await page.evaluate(async () => (await window.kaminBridge.listTabs())[147].id)
  const name = (await row(160).locator('.workspace-palette-title').innerText()).replace(/^Switch session:\s*/, '')
  assert.doesNotMatch(await row(160).innerText(), /session\.switch/)
  await input.fill(name)
  await list.locator('[aria-selected=true][aria-setsize="1"]').waitFor()
  await page.keyboard.press('Enter')
  await dialog.waitFor({ state: 'hidden' })
  const selected = page.locator('.ws-session-tab[aria-selected=true]')
  await page.waitForFunction(id => document.querySelector('.ws-session-tab[aria-selected=true]')?.dataset.tabId === id,
    target)
  assert.equal(await selected.count(), 1)
})
