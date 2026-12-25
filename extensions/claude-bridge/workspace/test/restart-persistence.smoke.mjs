import './linux-browser-only.mjs'
import { readFile, writeFile } from 'node:fs/promises'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { previewFixture } from './fixtures/preview-fixture.mjs'
import { verifyRestart } from '../acceptance/restart-persistence.mjs'

test('host replacement preserves the project file, setting, session, pinned conversation and draft', { timeout: 60000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true, persistentAuth: true })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  async function open() {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
    page.setDefaultTimeout(10000)
    await fixture.openPage(page)
    return page
  }
  const context = await browser.newContext()
  const page = await context.newPage()
  await fixture.openPage(page)
  await page.getByRole('button', { name: 'No folder session', exact: true }).click()
  await page.locator('#prompt-input').waitFor()
  await page.getByRole('button', { name: 'New session', exact: true }).click()
  await page.getByRole('tablist', { name: 'Open sessions', exact: true }).getByRole('tab').nth(1).waitFor()
  const id = await page.evaluate(() => window.kaminBridge.getActiveTab())
  await verifyRestart(page, id, {
    context, root: fixture.root, open,
    owned: {
      write: writeFile, read: path => readFile(path, 'utf8'),
      recreate: () => fixture.restart(true),
      get origin() { return fixture.origin },
    },
  })
})
