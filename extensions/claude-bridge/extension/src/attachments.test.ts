import { describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { isBase64 } from '@kamin/bridge-host/base64'
import { createHash, randomBytes } from 'node:crypto'
import { saveAttachment, saveAttachmentBytes, savePickedFile } from './attachments'

describe('attachment operation identity', () => {
  it('returns the committed file after a lost reply, including concurrent retries', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'audfix4-attachment-test-'))
    try {
      const save = saveAttachment as (bytes: string, name: string, root: string, operation: string) => Promise<string>
      const paths = await Promise.all(Array.from({ length: 3 }, () => save('aGVsbG8=', 'image.png', root, 'operation-1')))
      expect(new Set(paths).size).toBe(1)
      expect(await fs.readFile(paths[0], 'utf8')).toBe('hello')
      expect(await fs.readdir(root)).toHaveLength(1)
      expect(await save('aGVsbG8=', 'image.png', root, 'operation-1')).toBe(paths[0])
      await expect(save('d29ybGQ=', 'image.png', root, 'operation-1')).rejects.toThrow(/operation/i)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })
})

it('snapshots multi-chunk and empty picks and discards failed uploads', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-pick-'))
  try {
    const uploads = path.join(root, 'uploads')
    const source = path.join(root, 'данные.zip')
    for (const data of [randomBytes(1024 * 1024 + 137), Buffer.alloc(0)]) {
      await fs.writeFile(source, data)
      const saved = await savePickedFile(source, uploads)
      await fs.writeFile(source, 'changed')
      expect((await fs.readFile(saved)).equals(data)).toBe(true)
      const manifest = path.resolve(saved, '../../result.json')
      expect(JSON.parse(await fs.readFile(manifest, 'utf8'))).toEqual({
        name: path.basename(source), digest: createHash('sha256').update(data).digest('hex'),
      })
    }
    await expect(savePickedFile(root, uploads)).rejects.toThrow()
    expect(await fs.readdir(uploads)).toHaveLength(2)
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

describe('shared upload encoding', () => {
  it('saves a 4 MiB drag and accepts the maximum audio payload without regexp stack growth', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-large-drop-'))
    try {
      const data = Buffer.alloc(4 * 1024 * 1024, 0xfb)
      const file = await saveAttachment(data.toString('base64'), 'данные.bin', root, 'large-file')
      expect((await fs.readFile(file)).equals(data)).toBe(true)
      expect(await saveAttachmentBytes(data, 'данные.bin', root, 'large-file')).toBe(file)
      expect(isBase64(Buffer.alloc(8 * 1024 * 1024).toString('base64'), 11_184_812)).toBe(true)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('preserves empty uploads and only accepts padding at the end of a complete group', () => {
    for (const valid of ['', 'AQ==', 'AQI=', '+/8A']) expect(isBase64(valid)).toBe(true)
    for (const bad of [null, 1, 'abc', '===a', 'A===', 'AA=A', '=abc', 'AA==AAAA', 'abc\n', 'A-AA', 'A AA']) {
      expect(isBase64(bad)).toBe(false)
    }
    expect(isBase64('AQ==', 3)).toBe(false)
  })
})

it('keeps Unicode suffixes usable across platforms and rejects a changed retry payload', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-retry-'))
  try {
    const name = '🚀'.repeat(80) + '图.png'
    const bytes = Buffer.alloc(200000, 42)
    const saved = await saveAttachmentBytes(bytes, name, root, 'same')
    expect(Buffer.byteLength(path.basename(saved))).toBeLessThanOrEqual(255)
    expect(path.basename(saved)).toMatch(/^🚀+图\.png$/u)
    expect(await saveAttachmentBytes(bytes, name, root, 'same')).toBe(saved)
    await fs.writeFile(saved, Buffer.alloc(bytes.length, 43))
    await expect(saveAttachmentBytes(bytes, name, root, 'same')).rejects.toThrow(/changed/)
    expect(path.basename(await saveAttachmentBytes(bytes, 'NUL.txt. ', root))).toBe('_NUL.txt')
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})
