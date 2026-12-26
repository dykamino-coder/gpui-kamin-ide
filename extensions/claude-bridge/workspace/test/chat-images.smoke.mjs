import './linux-browser-only.mjs'
import { openFilePicker } from '../acceptance/attachments-settings.mjs'
import { waitForHost } from './fixtures/host-read.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { previewFixture } from './fixtures/preview-fixture.mjs'
import { fixtureEvidence, writeFixture } from '../acceptance/fixture-evidence.mjs'


test('client uploads survive replay and open alongside distinct Codex and Antigravity images', { timeout: 30000 }, async t => {
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const checks = await verifyImages(t, browser, 'codex', 'gpt-6.3-astra')
  assert.deepEqual(await verifyImages(t, browser, 'antigravity', 'gemini-4-neon-high'), checks)
  await writeFixture(t, browser, 'chat-images', { kind: 'partial-chat-images', checks })
})

async function verifyImages(t, browser, engine, model) {
  const fixture = await previewFixture(t, { conversations: true })
  const errors = []
  async function open(fresh) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } })
    page.setDefaultTimeout(6000)
    page.on('pageerror', error => errors.push(error.message))
    await fixture.openPage(page)
    if (fresh) await page.getByRole('button', { name: 'No folder session', exact: true }).click()
    await waitForHost(page, 6000, async () => {
      const [tab] = await window.kaminBridge.listTabs()
      return tab?.conversationId && tab.status === 'connected'
    })
    const [tab] = await page.evaluate(() => window.kaminBridge.listTabs())
    await fixture.waitForPeer(tab.conversationId)
    fixture.send(tab.conversationId, { type: 'jsonl:status', status: 'watching', replayComplete: true })
    return { page, tab }
  }
  const evidence = fixtureEvidence('chat-images', {
    picker: { ids: ['api:openFileDialog', 'invoke:open-file-dialog'],
      assertion: 'The real picker saves the selected PNG once and the composer submits its client path' },
    history: { ids: ['api:readUploadImage', 'invoke:attachment:image'],
      assertion: 'A fresh page after a host restart displays the original client bytes and a model image, and rejects modified uploads' },
  })
  const { page, tab } = await open(true)
  const src = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 640
    canvas.height = 480
    // Enough color variation to force a multipart WebSocket reply on replay.
    const ctx = canvas.getContext('2d')
    const pixels = ctx.createImageData(640, 480)
    for (let i = 0; i < pixels.data.length; i += 65536) {
      crypto.getRandomValues(pixels.data.subarray(i, i + 65536))
    }
    ctx.putImageData(pixels, 0, 0)
    return canvas.toDataURL()
  })
  const reply = await page.evaluate(engine => {
    const canvas = document.createElement('canvas')
    canvas.width = 640
    canvas.height = 480
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = engine === 'codex' ? '#16826b' : '#4782dc'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    return canvas.toDataURL()
  }, engine)
  assert.notEqual(reply, src)
  const png = src.split(',')[1]
  assert.ok(png.length > 256 * 1024)
  let file, submitted
  await evidence.prove('picker', async () => {
    await page.locator('#prompt-input').fill('Image test')
    await openFilePicker(page)
    await page.getByLabel('Attachments', { exact: true }).setInputFiles({
      name: 'test image.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64'),
    })
    await page.getByRole('button', { name: 'Upload', exact: true }).click()
    await page.locator('.attachment-item .chat-image-thumb').waitFor()
    await page.locator('[data-workspace-draft="saved"]').waitFor()
    file = await page.evaluate(async id => (await window.kaminBridge.invoke('workspace:draft:get', id)).value.attachments[0].path, tab.id)
    assert.equal(await fs.readFile(file, 'base64'), png)
    const copies = (await fs.readdir(fixture.root, { recursive: true })).filter(p => path.basename(p) === 'test image.png')
    assert.deepEqual(copies, [path.relative(fixture.root, file)])
    await page.locator('#prompt-input').press('Enter')
    submitted = await fixture.wait(frame => frame.type === 'session:submitText' && frame.data.includes('Image test'))
    assert.ok(submitted.data.endsWith(file))
    assert.ok(!JSON.stringify(submitted).includes(png))
  })
  fixture.send(tab.conversationId, { type: 'session:submission', id: submitted.submissionId, state: 'read', uuid: 'img-u' })
  const replay = () => fixture.send(tab.conversationId, { type: 'jsonl:entries', entries: [
    { type: 'user', uuid: 'img-u', _ord: 1, message: { role: 'user', content: submitted.data } },
    { type: 'assistant', uuid: 'img-a', _ord: 2, engine, message: { role: 'assistant', model,
      content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: reply.split(',')[1] } }] } },
  ] })
  async function checkImages(view) {
    replay()
    for (const role of ['user', 'assistant']) {
      const card = view.locator('.jsonl-entry-' + role)
      await card.locator('.chat-image-thumb').click()
      const modal = view.locator('dialog[open] img')
      await modal.evaluate(img => img.decode())
      assert.ok(await modal.getAttribute('src') === (role === 'user' ? src : reply), 'wrong modal image for ' + role)
      await view.keyboard.press('Escape')
      await modal.waitFor({ state: 'detached' })
    }
    assert.equal(await view.locator('.jsonl-entry-user .entry-text').innerText(), 'Image test')
    assert.equal(await view.locator('.jsonl-entry-assistant [data-engine-icon]').getAttribute('data-engine-icon'), engine)
  }
  await evidence.prove('history', async () => {
    await checkImages(page)
    await page.close()
    await fixture.restart()
    const resumed = await open(false)
    assert.equal(resumed.tab.conversationId, tab.conversationId)
    await checkImages(resumed.page)
    const view = resumed.page
    const panel = view.locator('.chat-panel')
    const thumbs = view.locator('.history-image')
    const sizes = () => thumbs.evaluateAll(nodes => nodes.map(n => [n.offsetWidth, n.offsetHeight]))
    const original = await sizes()
    assert.equal(original.length, 2)
    assert.ok(original.every(([w, h]) => w >= 100 && h >= 75))
    await thumbs.first().locator('button').click()
    fixture.send(tab.conversationId, { type: 'jsonl:entries', entries: [
      { type: 'assistant', uuid: 'long', _ord: 3, message: { role: 'assistant',
        content: [{ type: 'text', text: 'A paragraph of further conversation.\n\n'.repeat(75) }] } },
    ] })
    await view.waitForFunction(() => document.querySelector('.chat-panel').scrollHeight > 1500)
    await panel.evaluate(node => { node.scrollTop = node.scrollHeight })
    await thumbs.last().locator('img').waitFor({ state: 'detached' })
    assert.equal(await view.locator('dialog[open] img').getAttribute('src'), src)
    await view.keyboard.press('Escape')
    await view.locator('dialog[open]').waitFor({ state: 'detached' })
    await panel.evaluate(node => { node.scrollTop = node.scrollHeight })
    await thumbs.first().locator('img').waitFor({ state: 'detached' })
    assert.deepEqual(await sizes(), original)
    // Express user scroll intent so the replay's tail pin releases before restoring thumbnails.
    await panel.hover()
    await view.mouse.wheel(0, -1000000)
    await view.waitForFunction(() => document.querySelectorAll('.history-image img').length === 2)
    for (const [index, image] of (await thumbs.locator('img').all()).entries()) {
      await image.evaluate(img => img.decode())
      assert.ok(await image.getAttribute('src') === [src, reply][index], 'wrong restored thumbnail')
    }
    assert.deepEqual(await sizes(), original)
    await fs.writeFile(file, 'changed')
    assert.equal(await resumed.page.evaluate(p => window.kaminBridge.readUploadImage(p), file), null)
    await view.close()
    assert.deepEqual(errors, [])
  })
  return evidence.finish()
}
