//! Реальные размеры строк, нативная активация и выделение в Chromium.
import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { previewFixture } from './fixtures/preview-fixture.mjs'

test('Customize keeps the reading position and navigates large synced folders', { timeout: 120000 }, async t => {
  const reads = []
  let generation = 0
  const fixture = await previewFixture(t, { onSync(req, res) {
    req.resume()
    res.setHeader('Content-Type', 'application/json')
    if (req.url.endsWith('/tree')) {
      const children = Array.from({ length: 3000 }, (_, i) => ({ name: 'file-' + i, type: 'file', size: 12 }))
      const tree = [{ name: 'folder', type: 'dir', children }]
      res.end(JSON.stringify({ tokenId: 'fixture', basePath: '/base-' + ++generation,
        user: { path: '/user', exists: true, tree }, projects: [] }))
    } else if (req.url.includes('/file?')) {
      const path = new URL(req.url, 'http://fixture').searchParams.get('path')
      reads.push(path)
      res.end(JSON.stringify({ path, size: 12, content: 'file preview', truncated: false }))
    } else res.end('{"ok":true}')
  } })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 } })
  page.setDefaultTimeout(15000)
  await fixture.openPage(page)
  await page.getByRole('button', { name: 'Customize', exact: true }).click()
  await page.evaluate(() => {
    const host = window.kaminBridge
    const row = seq => ({ seq, ts: 100, level: 'warn', source: 'fixture',
      message: 'record-' + seq + (seq % 4 ? '' : '\nmore'), stack: 'selectable details ' + seq })
    host.ownErrors.listLogs = async () => Array.from({ length: 500 }, (_, i) => row(i + 1))
    host.onLogEntry = fn => {
      window.appendFixture = seq => fn(row(seq))
      return () => { delete window.appendFixture }
    }
  })
  await page.locator('#sidebar-logs-item').click()
  const list = page.getByRole('region', { name: 'Log entries' })
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  await list.locator('[data-log-id="500"]').waitFor()
  await settle()
  assert.ok(await list.locator('[data-log-id]').count() < 50)
  await page.evaluate(() => window.appendFixture(501))
  await list.locator('[data-log-id="501"]').waitFor()
  await settle()
  assert.ok(await list.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop < 2))
  await list.evaluate(el => { el.scrollTop = el.scrollHeight / 2 })
  await settle()
  const seq = await list.evaluate(el => [...el.querySelectorAll('[data-log-id]')]
    .find(row => row.getBoundingClientRect().top > el.getBoundingClientRect().top + 20).dataset.logId)
  const record = list.locator(`[data-log-id="${seq}"]`)
  const button = record.getByRole('button')
  await button.press('Enter')
  const detail = record.locator('pre')
  await detail.waitFor()
  assert.equal(await button.getAttribute('aria-expanded'), 'true')
  await button.press('Space')
  await detail.waitFor({ state: 'detached' })
  assert.equal(await button.getAttribute('aria-expanded'), 'false')
  await button.press('Enter')
  await detail.waitFor()
  await settle()
  const box = await detail.boundingBox()
  await page.mouse.move(box.x + 10, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + 130, box.y + box.height / 2, { steps: 6 })
  await page.mouse.up()
  assert.match(await page.evaluate(() => getSelection().toString()), /selectable/)
  const before = await record.boundingBox()
  await page.evaluate(() => { for (let i = 502; i <= 551; i++) window.appendFixture(i) })
  await settle()
  assert.ok(Math.abs((await record.boundingBox()).y - before.y) < 2)
  assert.equal(await button.getAttribute('aria-expanded'), 'true')

  await page.locator('#sidebar-sync-item').click()
  const tree = page.getByRole('tree', { name: 'Synced files' })
  await tree.waitFor()
  assert.equal(await tree.getByRole('treeitem').count(), 2)
  await tree.focus()
  for (const key of ['End', 'ArrowRight', 'End', 'Enter']) await page.keyboard.press(key)
  await page.getByText('file preview', { exact: true }).waitFor()
  assert.deepEqual(reads, ['/user/folder/file-2999'])
  await page.keyboard.press('Tab')
  assert.ok(await page.getByRole('region', { name: /Preview of .*file-2999/ }).evaluate(el => el === document.activeElement))
  const selected = tree.locator('[aria-selected=true]')
  assert.match(await selected.innerText(), /file-2999/)
  assert.ok(await tree.getByRole('treeitem').count() < 50)
  const offset = await tree.evaluate(el => el.scrollTop)
  assert.ok(offset > 0)
  await page.getByRole('button', { name: 'Reload', exact: true }).click()
  await page.getByText('/base-2', { exact: true }).waitFor()
  assert.equal(await tree.evaluate(el => el.scrollTop), offset)
  assert.equal(await tree.getAttribute('aria-activedescendant'), await selected.getAttribute('id'))
  await tree.press('ArrowLeft')
  await tree.press('ArrowLeft')
  assert.equal(await tree.getByRole('treeitem').count(), 2)
})
