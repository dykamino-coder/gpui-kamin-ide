import { describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { saveAttachment } from './attachments'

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
