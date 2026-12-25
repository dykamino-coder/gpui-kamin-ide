import './linux-browser-only.mjs'
import test from 'node:test'
import { chromium } from 'playwright'
import { verifyPreview } from '../acceptance/preview-hmr.mjs'
import { previewFixture } from './fixtures/preview-fixture.mjs'

test('the live HMR assertions exercise the shared MCP path with a synthetic peer', { timeout: 90000 }, async t => {
  const fixture = await previewFixture(t)
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(15000)
  await fixture.openPage(page)
  await page.getByRole('button', { name: 'No folder session', exact: true }).click()
  await fixture.wait(frame => frame.type === 'session:create')
  await verifyPreview(page, fixture.tool)
})
