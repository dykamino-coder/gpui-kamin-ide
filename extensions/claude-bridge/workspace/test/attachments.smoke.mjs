import './linux-browser-only.mjs'
import { ready } from '../acceptance/browser.mjs'
import { verifyAttachmentSettings } from '../acceptance/attachments-settings.mjs'
import { imageTransfer, verifyDraftImage, verifyBrowserTransfers } from '../acceptance/browser-transfers.mjs'
import { firstConversation, waitForHost } from './fixtures/host-read.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { previewFixture } from './fixtures/preview-fixture.mjs'
import { fixtureEvidence, writeFixture } from '../acceptance/fixture-evidence.mjs'

test('the acceptance handler dismisses notices only after the foreground action closes', async t => {
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(3000)
  const html = `
    <dialog class="browser-effect" open><form method="dialog"><button>Dismiss</button></form></dialog>
    <dialog class="browser-effect" id="action"><form method="dialog"><button>Download</button></form></dialog>
    <button>Continue</button>
    <script>window.bridgeCmd = {}; document.querySelector('#action').showModal()</script>`
  await ready(page, 'data:text/html,' + encodeURIComponent(html))
  await page.getByRole('button', { name: 'Download' }).click()
  assert.equal(await page.locator('dialog[open]').count(), 1)
  await page.getByRole('button', { name: 'Continue' }).click()
  assert.equal(await page.locator('dialog[open]').count(), 0)
})

test('image preview, folder and file drafts survive page replacement together', { timeout: 35000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const context = await browser.newContext()
  async function open() {
    const page = await context.newPage()
    page.setDefaultTimeout(5000)
    await fixture.openPage(page)
    return page
  }
  const page = await open()
  await page.getByRole('button', { name: 'No folder session', exact: true }).click()
  const tab = await firstConversation(page, 5000)
  await fixture.waitForPeer(tab.conversationId)
  fixture.send(tab.conversationId, { type: 'jsonl:status', status: 'watching', replayComplete: true })
  await verifyAttachmentSettings(page, tab.id, fixture.root, file => fs.readFile(file, 'utf8'), open)
})

test('drop, paste, image selection and browser clipboard use the shared client', { timeout: 35000 }, async t => {
  const fixture = await previewFixture(t, { conversations: true })
  const browser = await chromium.launch({ headless: true })
  t.after(() => browser.close())
  const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'], acceptDownloads: true })
  const page = await context.newPage()
  page.setDefaultTimeout(5000)
  await fixture.openPage(page)
  await page.getByRole('button', { name: 'No folder session', exact: true }).click()
  const tab = await firstConversation(page, 5000)
  await fixture.waitForPeer(tab.conversationId)
  fixture.send(tab.conversationId, { type: 'jsonl:status', status: 'watching', replayComplete: true })
  const evidence = fixtureEvidence('attachments', {
    folders: { ids: ['api:transferFolder', 'invoke:attachment:folder'],
      assertion: 'Folder picker and Chromium directory drop retain nested files in a single draft item each.' },
    transfer: { ids: ['api:saveDroppedFile', 'invoke:save-dropped-file'],
      assertion: 'DOM drop and paste events attach two WebP images to the same draft with intact stored bytes and visible previews.' },
    clipboard: { ids: ['api:saveClipboardImage', 'invoke:save-clipboard-image', 'api:readFileAsBase64', 'invoke:fs:read-base64',
      'api:pathExists', 'invoke:fs:path-exists'],
      assertion: 'The WebP clipboard payload keeps its format, can be read back byte-for-byte, and missing paths fail cleanly.' },
    picker: { ids: ['api:openImageDialog', 'invoke:open-image-dialog'],
      assertion: 'The image picker advertises WebP and returns the original image content and type.' },
    text: { ids: ['api:writeClipboard', 'invoke:write-clipboard', 'api:readClipboard', 'invoke:read-clipboard'],
      assertion: 'Explicit copy and paste actions round-trip Unicode through the browser clipboard and a cancelled read rejects.' },
    export: { ids: ['api:saveTextAs', 'invoke:save-text-as'],
      assertion: 'Browser download preserves the requested file name and the exact UTF-8 text.' },
  })
  const src = await page.evaluate(() => document.createElement('canvas').toDataURL('image/webp'))
  assert.ok(src.startsWith('data:image/webp;base64,'))
  const data = src.split(',')[1]
  await evidence.prove('transfer', async () => {
    const input = page.locator('#prompt-input')
    await input.fill('Attachment check')
    for (const kind of ['drop', 'paste']) {
      await imageTransfer(input, kind, data)
      await page.locator('.attachment-item .chat-image-thumb').nth(kind === 'drop' ? 0 : 1).waitFor()
    }
    await waitForHost(page, 5000, async id => (await window.kaminBridge.invoke('workspace:draft:get', id)).value.attachments.length === 2, tab.id)
    const files = await page.evaluate(async id => (await window.kaminBridge.invoke('workspace:draft:get', id)).value.attachments, tab.id)
    assert.deepEqual(files.map(f => path.basename(f.path)), ['файл.WEBP', 'clipboard.webp'])
    for (const f of files) {
      assert.equal(f.dataUri, undefined)
      assert.equal(await fs.readFile(f.path, 'base64'), data)
    }
    const restored = await context.newPage()
    restored.setDefaultTimeout(5000)
    await fixture.openPage(restored)
    const thumbnails = restored.locator('.attachment-item .chat-image-thumb img')
    await thumbnails.nth(1).waitFor()
    for (const image of await thumbnails.all()) assert.equal(await image.getAttribute('src'), src)
    await restored.close()
    await verifyDraftImage(page, src)
  })
  await verifyBrowserTransfers(page, src, evidence.prove)
  await evidence.prove('folders', async () => {
    const attached = []
    const paths = ['Выбор', 'Перенос'].map(name => path.join(fixture.root, name))
    const payload = Buffer.alloc(1024 * 1024 + 23, 75)
    const input = page.locator('#prompt-input')
    for (const [i, dir] of paths.entries()) {
      await fs.mkdir(path.join(dir, 'nested'), { recursive: true })
      await fs.mkdir(path.join(dir, 'empty'))
      await fs.writeFile(path.join(dir, 'same.txt'), 'top')
      await fs.writeFile(path.join(dir, 'nested', 'same.txt'), payload)
      if (!i) {
        await page.getByRole('button', { name: 'Attach files or folder' }).click()
        const selected = page.waitForEvent('filechooser')
        await page.getByRole('menuitem', { name: 'Folder', exact: true }).click()
        await (await selected).setFiles(dir)
      } else {
        for (let j = 0; j < 105; j++) await fs.writeFile(path.join(dir, j + '.txt'), '')
        const session = await context.newCDPSession(page)
        const box = await input.boundingBox()
        for (const type of ['dragEnter', 'dragOver', 'drop'])
          await session.send('Input.dispatchDragEvent', { type, x: box.x + 4, y: box.y + 4,
            data: { items: [], files: [dir], dragOperationsMask: 1 } })
        await session.detach()
      }
      const name = path.basename(dir)
      await page.locator('.attachment-item').filter({ hasText: name }).locator('.fa-folder').waitFor()
      const saved = await waitForHost(page, 5000, async ({ id, name }) =>
        (await window.kaminBridge.invoke('workspace:draft:get', id)).value.attachments.find(a => a.name === name),
      { id: tab.id, name })
      attached.push(saved.path)
      assert.notEqual(saved.path, dir)
      assert.equal(await fs.readFile(path.join(saved.path, 'same.txt'), 'utf8'), 'top')
      assert.ok((await fs.readFile(path.join(saved.path, 'nested', 'same.txt'))).equals(payload))
      if (i) {
        assert.deepEqual(await fs.readdir(path.join(saved.path, 'empty')), [])
        assert.equal((await fs.readdir(saved.path)).length, 108)
      }
    }
    assert.equal(await page.locator('.attachment-item .fa-folder').count(), 2)
    await input.fill('Review both directories')
    await input.press('Enter')
    const sent = await fixture.wait(frame => frame.type === 'session:submitText' && frame.data.includes('Review both directories'))
    assert.ok(sent.data.endsWith(attached.join('\n')))
  })
  await writeFixture(t, browser, 'attachments', { kind: 'partial-attachments', checks: evidence.finish() })
})
