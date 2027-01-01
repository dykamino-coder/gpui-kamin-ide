import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { replaceFile, replaceFileAsync } from './replace-file'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'replace-file-'))
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

describe.each([
  ['at once', (file: string, text: string) => Promise.resolve().then(() => replaceFile(file, text))],
  ['without holding the event loop', replaceFileAsync],
])('%s', (_, replace) => {
  it('replaces the content and leaves nothing beside the file', async () => {
    const file = path.join(dir, 'a.json')
    await replace(file, 'first')
    await replace(file, 'second')
    expect(fs.readFileSync(file, 'utf8')).toBe('second')
    expect(fs.readdirSync(dir)).toEqual(['a.json'])
  })

  it('keeps the old file and no half-written one when the write fails', async () => {
    const file = path.join(dir, 'a.json')
    await replace(file, 'old')
    vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw new Error('the disk said no')
    })
    vi.spyOn(fs.promises, 'rename').mockRejectedValue(new Error('the disk said no'))
    await expect(replace(file, 'new')).rejects.toThrow('the disk said no')
    expect(fs.readFileSync(file, 'utf8')).toBe('old')
    expect(fs.readdirSync(dir)).toEqual(['a.json'])
  })
})
