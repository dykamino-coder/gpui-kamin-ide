import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { previewFixture } from './fixtures/preview-fixture.mjs'

// The page to sign in and the one that waits for the host have the colors of the
// workspace: those of the system, or those the person chose here before.
test('the page without its host keeps the theme of the workspace', { timeout: 60000 }, async t => {
  const fixture = await previewFixture(t, { persistentAuth: true })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' })
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  const back = selector => page.locator(selector).evaluate(element => getComputedStyle(element).backgroundColor)
  const LIGHT = 'rgb(252, 252, 251)', DARK = 'rgb(12, 12, 14)'

  await page.goto(fixture.origin)
  await page.locator('#workspace-login:not([hidden])').waitFor()
  assert.equal(await back('#workspace-gate'), LIGHT)
  const brand = page.locator('#workspace-gate .ws-brand')
  assert.equal(await brand.innerText(), 'KBridge')
  await brand.locator('svg').waitFor()
  const token = page.locator('#workspace-token')
  await token.focus()
  assert.deepEqual(await token.evaluate(input => {
    const style = getComputedStyle(input)
    return [style.borderWidth, style.outlineStyle, style.boxShadow]
  }), ['1px', 'none', 'none'])
  await token.fill('synthetic-preview-token')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  const theme = page.getByRole('button', { name: 'Toggle theme', exact: true })
  await theme.waitFor()
  await page.getByRole('heading', { name: 'KBridge', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Customize' }).locator('.fa-sliders').waitFor()
  await page.getByText('Open a chat to see its console output here.').waitFor()
  assert.equal(await page.evaluate(() => localStorage.length), 0, 'a page that follows the system keeps nothing')
  await theme.click()
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark')

  // Not connected yet: the page that waits is dark as well.
  let refused = true
  await page.routeWebSocket(/./, socket => { if (refused) socket.close(); else socket.connectToServer() })
  await page.reload()
  await page.locator('#workspace-gate:not([hidden])').waitFor()
  assert.equal(await back('#workspace-gate'), DARK)
  refused = false
  await page.reload()
  await theme.waitFor()
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark')
  // An open workspace stays when its host is gone, and says so.
  await fixture.shutdown()
  await page.locator('[data-lost-link="workspace"]').first().waitFor()
  assert.equal(await page.locator('#workspace-gate').isHidden(), true)
  assert.equal(await back('body'), DARK)
  await page.getByText('A chat can be opened when it is back.').waitFor()
  if (process.env.BRIDGE_BROWSER_SCREENSHOT) await page.screenshot({ path: process.env.BRIDGE_BROWSER_SCREENSHOT })
})
