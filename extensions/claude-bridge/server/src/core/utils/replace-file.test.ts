import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { replaceFile } from './replace-file'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'replace-file-'))
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

it('replaces the content and leaves nothing beside the file', () => {
  const file = path.join(dir, 'a.json')
  replaceFile(file, 'first')
  replaceFile(file, 'second')
  expect(fs.readFileSync(file, 'utf8')).toBe('second')
  expect(fs.readdirSync(dir)).toEqual(['a.json'])
})

it('keeps the old file and no half-written one when the write fails', () => {
  const file = path.join(dir, 'a.json')
  replaceFile(file, 'old')
  vi.spyOn(fs, 'renameSync').mockImplementation(() => {
    throw new Error('the disk said no')
  })
  expect(() => replaceFile(file, 'new')).toThrow('the disk said no')
  expect(fs.readFileSync(file, 'utf8')).toBe('old')
  expect(fs.readdirSync(dir)).toEqual(['a.json'])
})
