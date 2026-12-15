import assert from 'node:assert/strict'
import { CheckFailure } from './report.mjs'
import fs from 'node:fs/promises'
import path from 'node:path'

export async function imageTransfer(input, kind, data) {
  const accepted = await input.evaluate((node, { kind, data }) => {
    const transfer = new DataTransfer()
    const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0))
    transfer.items.add(new File([bytes], kind === 'drop' ? 'файл.WEBP' : 'clipboard', { type: kind === 'drop' ? '' : 'image/webp' }))
    const init = { bubbles: true, cancelable: true, dataTransfer: transfer, clipboardData: transfer }
    if (kind === 'drop') for (const type of ['dragenter', 'dragover']) node.dispatchEvent(new DragEvent(type, init))
    return !node.dispatchEvent(kind === 'drop' ? new DragEvent(kind, init) : new ClipboardEvent(kind, init))
  }, { kind, data })
  assert.ok(accepted)
}

export async function verifyDraftImage(page, src) {
  const thumb = page.locator('.attachment-item .chat-image-thumb').first()
  await thumb.click()
  const dialog = page.locator('dialog.chat-image-dialog[open]')
  const image = dialog.locator('img')
  await image.evaluate(img => img.decode())
  assert.ok(await image.getAttribute('src') === src, 'Unexpected preview bytes')
  await dialog.getByRole('button', { name: 'View actual size' }).click()
  await dialog.getByRole('button', { name: 'Fit image' }).click()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
}

// Run the same actions against both the fixture and the isolated live workspace.
export async function verifyBrowserTransfers(page, src, prove = (name, run) =>
  run().catch(() => { throw new CheckFailure('TRANSFER_' + name.toUpperCase()) })) {
  const data = src.split(',')[1]
  await prove('clipboard', async () => {
    const file = await page.evaluate(data => window.kaminBridge.saveClipboardImage(data, 'image/webp'), data)
    assert.equal(path.basename(file), 'pasted-image.webp')
    const values = await page.evaluate(async file => {
      const b = window.kaminBridge
      return [await b.pathExists(file), await b.pathExists(file + '.missing'), await b.readFileAsBase64(file),
        (await b.readFileAsBase64(file + '.missing')).ok, await b.readUploadImage(file)]
    }, file)
    assert.deepEqual(values, [true, false, { ok: true, base64: data, mimeType: 'image/webp' }, false, src])
  })
  const action = page.getByRole('dialog', { name: 'Bridge workspace action' })
  const button = name => action.getByRole('button', { name, exact: true })
  await prove('picker', async () => {
    const [[image]] = await Promise.all([
      page.evaluate(() => window.kaminBridge.openImageDialog()),
      (async () => {
        const input = page.getByLabel('Attachments', { exact: true })
        assert.ok((await input.getAttribute('accept')).split(',').includes('.webp'))
        await input.setInputFiles({ name: 'selected.webp', mimeType: 'image/webp', buffer: Buffer.from(data, 'base64') })
        await button('Upload').click()
      })(),
    ])
    assert.deepEqual([image.name, image.base64, image.mimeType], ['selected.webp', data, 'image/webp'])
  })
  const text = 'Привет 🚀'
  await prove('text', async () => {
    await Promise.all([page.evaluate(value => window.kaminBridge.writeClipboard(value), text), button('Copy').click()])
    const [read] = await Promise.all([page.evaluate(() => window.kaminBridge.readClipboard()), button('Paste').click()])
    assert.equal(read, text)
    const [cancel] = await Promise.all([
      page.evaluate(() => window.kaminBridge.readClipboard().catch(e => e.message)),
      button('Cancel').click(),
    ])
    assert.match(cancel, /cancelled/i)
  })
  await prove('export', async () => {
    const [file, save] = await Promise.all([
      page.waitForEvent('download'),
      page.evaluate(value => window.kaminBridge.saveTextAs(value, 'export.txt'), text),
      button('Download').click(),
    ])
    assert.equal(file.suggestedFilename(), 'export.txt')
    assert.equal(await fs.readFile(await file.path(), 'utf8'), text)
    assert.equal(save.ok, true)
  })
}
