import { clipboardImageName, imageFileName, imageMime } from '@kamin/bridge-contracts/attachment-formats'
import { afterEach, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { saveAttachmentBytes } from './attachments'
import { imageRoot, uploadImage } from '@kamin/bridge-host/upload-image'

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true })
})

it('reopens only committed client images, including browser uploads', async () => {
  const storage = await fs.mkdtemp(path.join(os.tmpdir(), 'chat-image-test-'))
  roots.push(storage)
  const name = 'test image.PNG'
  const bytes = Buffer.from('image')
  for (const root of [imageRoot(storage, name), path.join(storage, '.bridge-uploads')]) {
    const file = await saveAttachmentBytes(bytes, name, root, 'upload-1')
    expect(await uploadImage(file, storage, storage)).toBe('data:image/png;base64,aW1hZ2U=')
    expect(await uploadImage(file, storage + '-other')).toBeNull()
    expect(await uploadImage(path.join(storage, name), storage)).toBeNull()
    await fs.writeFile(file, 'replaced')
    expect(await uploadImage(file, storage, storage)).toBeNull()
  }
  expect(imageRoot(storage, 'report.pdf')).toBeUndefined()
})

it('keeps image formats consistent across clipboard, file names and replay', () => {
  for (const type of ['png', 'jpeg', 'gif', 'webp', 'bmp', 'avif', 'svg+xml']) {
    const mime = 'image/' + type
    expect(imageMime(clipboardImageName(mime))).toBe(mime)
    expect(imageMime(imageFileName('image', mime))).toBe(mime)
  }
  expect(imageFileName('example.JPEG', 'image/jpeg')).toBe('example.JPEG')
  expect(() => clipboardImageName('text/plain')).toThrow(/Unsupported/)
})
