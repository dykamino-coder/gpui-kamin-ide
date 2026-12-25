import { afterEach, beforeEach, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pickedAttachments } from './picked-attachments'

let root = ''
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-picked-')) })
afterEach(() => fs.rm(root, { recursive: true, force: true }))

it('attaches a file of any size by its own path and copies nothing', async () => {
  const storage = path.join(root, 'storage')
  const file = path.join(root, 'большой архив.zip')
  const handle = await fs.open(file, 'w')
  // fs.readFile refuses more than 2 GiB, so reading it whole would throw.
  await handle.truncate(3 * 1024 ** 3).finally(() => handle.close())
  expect(await pickedAttachments([file], storage)).toEqual([
    { path: file, name: path.basename(file), ext: 'zip', base64: '', mimeType: '', isImage: false },
  ])
  expect(await fs.readdir(root)).toEqual([path.basename(file)])
})

it('copies an image, so that the chat shows it after the original has changed', async () => {
  const storage = path.join(root, 'storage')
  const file = path.join(root, 'shot.PNG')
  await fs.writeFile(file, 'pixels')
  const [picked] = await pickedAttachments([file], storage)
  await fs.writeFile(file, 'changed')
  expect(picked).toMatchObject({ name: 'shot.PNG', ext: 'png', mimeType: 'image/png', isImage: true })
  expect(picked!.path.startsWith(storage)).toBe(true)
  expect(await fs.readFile(picked!.path, 'utf8')).toBe('pixels')
  expect(Buffer.from(picked!.base64, 'base64').toString()).toBe('pixels')
  // An image that is already a saved upload keeps its place.
  expect((await pickedAttachments([picked!.path], storage))[0]!.path).toBe(picked!.path)
})
