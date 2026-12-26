import { imageTransfer, verifyDraftImage, verifyBrowserTransfers } from './browser-transfers.mjs'
import { randomUUID } from 'node:crypto'
import { basename, join, resolve, sep } from 'node:path'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { check } from './report.mjs'
import { poll } from './resources.mjs'

async function attachments(page, id) {
  return page.evaluate(async id => {
    const b = window.kaminBridge
    if (await b.getActiveTab() !== id) return
    const draft = await b.invoke('workspace:draft:get', id)
    return draft?.value?.attachments?.map(({ name, path }) => ({ name, path }))
  }, id)
}

export const configuredModel = page => page.evaluate(async () => (await window.kaminBridge.getConfig()).whisperModel)

export async function changeModel(page) {
  const model = await page.evaluate(async () => {
    const b = window.kaminBridge
    const config = await b.getConfig()
    const whisperModel = config.whisperModel === 'medium' ? 'large' : 'medium'
    await b.setConfig({ ...config, whisperModel })
    return whisperModel
  })
  await poll(async () => await configuredModel(page) === model, { code: 'SETTING_WRITE' })
  return model
}

export async function openFilePicker(page) {
  await page.getByRole('button', { name: 'Attach files or folder', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Files', exact: true }).click()
}

// Browser files live in the runner. The host receives only transferred bytes.
async function mixedSelection(page, id, read) {
  const source = await mkdtemp(join(tmpdir(), 'bridge-mixed-'))
  const files = ['Выбор', 'Перенос', 'быстрый.txt']
  const values = files.map(() => randomUUID())
  const paths = files.map(name => join(source, name))
  const nested = i => i < 2 ? ['nested', 'same.txt'] : []
  try {
    for (const [i, path] of paths.entries()) {
      if (i < 2) await mkdir(join(path, 'nested'), { recursive: true })
      await writeFile(join(path, ...nested(i)), values[i])
    }
    await page.getByRole('button', { name: 'Attach files or folder', exact: true }).click()
    const selected = page.waitForEvent('filechooser')
    await page.getByRole('menuitem', { name: 'Folder', exact: true }).click()
    await (await selected).setFiles(paths[0])
    const chip = (p, name) => p.locator('.attachment-item').filter({ hasText: name })
    await chip(page, files[0]).waitFor()
    const session = await page.context().newCDPSession(page)
    try {
      const box = await page.locator('#prompt-input').boundingBox()
      check(box, 'DROP_TARGET')
      for (const type of ['dragEnter', 'dragOver', 'drop'])
        await session.send('Input.dispatchDragEvent', { type, x: box.x + 4, y: box.y + 4,
          data: { items: [], files: paths.slice(1), dragOperationsMask: 1 } })
    } finally { await session.detach() }
    for (const name of files) await chip(page, name).waitFor()
    await poll(async () => (await attachments(page, id))?.length === 4, { code: 'DROP_DRAFT' })
    const saved = await attachments(page, id)
    return async (current, count) => {
      const restored = await attachments(current, id)
      check(restored?.length === count, 'DROP_RESTORED_COUNT')
      for (const [i, name] of files.entries()) {
        await chip(current, name).waitFor()
        const item = restored.find(a => a.name === name)
        check(item?.path && item.path !== paths[i] && saved.some(a => a.name === name && a.path === item.path),
          'DROP_RESTORED_PATH')
        check(await read(join(item.path, ...nested(i))) === values[i], 'DROP_RESTORED_BYTES')
      }
    }
  } finally { await rm(source, { recursive: true, force: true }) }
}

export async function verifyAttachmentSettings(page, id, root, read, reopen) {
  const name = randomUUID() + '.txt'
  const text = 'Проверка вложения 📎 ' + randomUUID()
  await page.locator('[data-workspace-draft="saved"]').waitFor()
  await openFilePicker(page)
  await page.getByLabel('Attachments', { exact: true }).setInputFiles({
    name, mimeType: 'text/plain', buffer: Buffer.from(text),
  })
  await page.getByRole('button', { name: 'Upload', exact: true }).click()
  const chip = p => p.locator('.attachment-item').filter({ hasText: name })
  await chip(page).waitFor()
  await poll(async () => (await attachments(page, id))?.length === 1, { code: 'UPLOAD_DRAFT' })
  const [{ path }] = await attachments(page, id)
  check(typeof path === 'string' && basename(path) === name &&
    resolve(path).startsWith(join(root, '.bridge-uploads') + sep), 'UPLOAD_PATH')
  check(await read(path) === text, 'UPLOAD_CONTENT')
  const verifyMixed = await mixedSelection(page, id, read)
  await verifyMixed(page, 4)
  const src = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#4875d7'
    ctx.fillRect(0, 0, 120, 100)
    return canvas.toDataURL('image/webp')
  })
  check(src.startsWith('data:image/webp;base64,'), 'WEBP_ENCODING')
  await imageTransfer(page.locator('#prompt-input'), 'paste', src.split(',')[1])
  await verifyDraftImage(page, src)
  await poll(async () => (await attachments(page, id))?.length === 5, { code: 'IMAGE_DRAFT' })
  const upload = (await attachments(page, id)).find(item => item.name === 'clipboard' && basename(item.path) === 'clipboard.webp')
  check(upload?.path && resolve(upload.path).startsWith(join(root, '.bridge-uploads') + sep), 'IMAGE_PATH')
  const model = await changeModel(page)
  await page.close()
  const next = await reopen()
  await chip(next).waitFor()
  check(await configuredModel(next) === model, 'SETTING_REOPEN')
  await verifyMixed(next, 5)
  await verifyDraftImage(next, src)
  check((await attachments(next, id)).some(item => item.path === upload.path) &&
    await next.evaluate(file => window.kaminBridge.readUploadImage(file), upload.path) === src, 'IMAGE_REOPEN')
  const context = next.context()
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(next.url()).origin })
  try { await verifyBrowserTransfers(next, src) }
  finally { await context.clearPermissions() }
  check((await attachments(next, id)).some(a => a.name === name && a.path === path) &&
    await read(path) === text, 'UPLOAD_REOPEN')
  return next
}
