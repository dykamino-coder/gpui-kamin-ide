import './linux-browser-only.mjs'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { previewFixture } from './fixtures/preview-fixture.mjs'
import { permissionCard } from '../acceptance/permission.mjs'
import { waitForHost } from './fixtures/host-read.mjs'

test('a write requested without a page remains inspectable until explicitly approved', { timeout: 45000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true, filePanel: true })
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const context = await browser.newContext({ viewport: { width: 360, height: 780 } })
  context.setDefaultTimeout(6000)
  async function open() {
    const page = await context.newPage()
    await fixture.openPage(page)
    return page
  }
  async function detach(page) {
    const detached = fixture.waitForDetach()
    await page.close()
    await detached
    assert.equal(context.pages().length, 0)
  }

  const first = await open()
  const tab = await first.evaluate(async () => window.kaminBridge.createTab(await window.kaminBridge.getConfig()))
  const conversationId = await waitForHost(first, 6000, async id =>
    (await window.kaminBridge.listTabs()).find(t => t.id === id)?.conversationId, tab)
  await first.evaluate(async ({ tab, conversationId }) => {
    const bridge = window.kaminBridge
    bridge.changePermissionMode(tab, 'default', conversationId, true)
    await bridge.listTabs()
  }, { tab, conversationId })
  await detach(first)

  const file = path.join(fixture.root, 'review.txt')
  const content = '📝 Проверка длинного текста. '.repeat(12) + '<b>END</b>'
  const barrier = path.join(fixture.root, 'ready.txt')
  await writeFile(barrier, 'ready')
  const pending = fixture.tool('Write', { file_path: file, content }, conversationId)
  pending.catch(() => {}) // A UI assertion may fail before the peer deadline.
  // A later read on the same socket must finish before any page is opened.
  await fixture.tool('Read', { file_path: barrier }, conversationId)
  await assert.rejects(readFile(file), { code: 'ENOENT' })

  const card = page => page.getByRole('group', { name: 'Permission for Write' })
  async function inspect(page) {
    const prompt = card(page)
    const show = prompt.getByRole('button', { name: 'Show full input' })
    await show.waitFor()
    const pre = prompt.locator('pre')
    assert.doesNotMatch(await pre.innerText(), /END/)
    await show.press('Enter')
    assert.deepEqual(JSON.parse(await pre.textContent()), { file_path: file, content })
    assert.equal(await pre.locator('b').count(), 0)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    await assert.rejects(readFile(file), { code: 'ENOENT' })
    return prompt.getAttribute('data-request-id')
  }
  const second = await open()
  const requestId = await inspect(second)
  assert.ok(requestId)
  await detach(second)
  const page = await open()
  assert.equal(await inspect(page), requestId)
  await card(page).getByRole('button', { name: 'Allow', exact: true }).click()
  assert.equal((await pending).requestId, requestId)
  await card(page).waitFor({ state: 'hidden' })
  assert.equal(await readFile(file, 'utf8'), content)
  assert.equal(fixture.receivedFrames().filter(f => f.type === 'mcp:response' && f.requestId === requestId).length, 1)

  await detach(page)
  const marker = path.join(fixture.root, 'approved.txt')
  const command = `echo approved >> '${marker.replaceAll("'", "'\\''")}'`
  const shell = fixture.tool('Bash', { command, description: 'Long description '.repeat(20) }, conversationId)
  shell.catch(() => {})
  await fixture.tool('Read', { file_path: barrier }, conversationId)
  const restored = await open()
  const id = await restored.getByRole('group', { name: 'Permission for Bash' }).getAttribute('data-request-id')
  await assert.rejects(permissionCard(restored, id, command + ' extra'), { code: 'PERMISSION_CARD' })
  await permissionCard(restored, id, command)
  await detach(restored)
  await assert.rejects(readFile(marker), { code: 'ENOENT' })
  const final = await open()
  const shellCard = await permissionCard(final, id, command)
  await shellCard.getByRole('button', { name: 'Allow', exact: true }).click()
  assert.equal((await shell).requestId, id)
  await shellCard.waitFor({ state: 'hidden' })
  assert.equal(await readFile(marker, 'utf8'), 'approved\n')
  assert.equal(fixture.receivedFrames().filter(f => f.type === 'mcp:response' && f.requestId === id).length, 1)
})
