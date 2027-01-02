// A form over the page: one save, nothing typed is lost by a stray click, the keyboard stays inside.
import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { previewFixture } from './fixtures/preview-fixture.mjs'

const output = process.env.KAMIN_SHOTS

test('the hook form keeps what was typed and saves it once', { timeout: 60_000 }, async t => {
  const fixture = await previewFixture(t, {})
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1100, height: 820 }, colorScheme: 'dark' })
  page.setDefaultTimeout(8000)
  await fixture.openPage(page)
  const shots = async name => {
    if (!output) return
    for (const width of [1100, 390]) for (const theme of ['dark', 'light']) {
      await page.setViewportSize({ width, height: 820 })
      await page.evaluate(value => { document.documentElement.dataset.theme = value }, theme)
      await page.waitForTimeout(300)
      await page.screenshot({ path: path.join(output, `${name}-${width}-${theme}.png`) })
    }
    await page.setViewportSize({ width: 1100, height: 820 })
  }
  await page.getByRole('button', { name: 'Customize', exact: true }).click()
  await page.locator('#sidebar-hooks-item').click()
  const create = page.getByRole('button', { name: 'New hook', exact: true })
  const form = page.getByRole('dialog', { name: 'New hook' })
  const question = page.getByRole('dialog', { name: 'Discard changes?' })

  await create.click()
  await form.waitFor()
  await page.keyboard.press('Escape')
  await form.waitFor({ state: 'hidden' })
  assert.equal(await create.evaluate(button => button === document.activeElement), true, 'an untouched form closes at once')

  await create.click()
  const command = form.locator('textarea, input:not([type=checkbox])').filter({ visible: true })
  const field = command.nth(await command.count() > 1 ? 1 : 0)
  await field.fill('echo kept')
  await page.mouse.click(5, 5)
  await question.waitFor()
  await shots('discard')
  await page.keyboard.press('Escape')
  await question.waitFor({ state: 'hidden' })
  assert.equal(await field.inputValue(), 'echo kept')
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press(i % 3 ? 'Tab' : 'Shift+Tab')
    assert.equal(await form.evaluate(box => box.contains(document.activeElement)), true, 'the keyboard stays in the form')
  }
  await shots('hook')
  await form.getByRole('button', { name: 'Save', exact: true }).dblclick()
  await form.waitFor({ state: 'hidden' })
  const settings = await page.evaluate(() => window.kaminBridge.hooksList())
  assert.equal(JSON.stringify(settings).split('echo kept').length - 1, 1, 'two fast clicks save one hook')
})