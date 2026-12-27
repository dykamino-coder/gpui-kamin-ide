import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readHeldNotices, heldNoticesPath } from '../pty/claude-held-notices'
import { claudeModelSwitch } from '../pty/claude-model-switch'
import { fileSize, sizeIfPresent } from './file-state'

let root: string
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-unreadable-'))
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true })
})

function fault(file: string, operation: 'statSync' | 'readFileSync') {
  const check = (candidate: unknown) => {
    if (String(candidate) === file) throw Object.assign(new Error('EIO'), { code: 'EIO' })
  }
  const { statSync, readFileSync } = fs
  if (operation === 'statSync')
    vi.spyOn(fs, operation).mockImplementation(
      new Proxy(statSync, {
        apply(target, self, args) {
          check(args[0])
          return Reflect.apply(target, self, args)
        },
      }),
    )
  else
    vi.spyOn(fs, operation).mockImplementation(
      new Proxy(readFileSync, {
        apply(target, self, args) {
          check(args[0])
          return Reflect.apply(target, self, args)
        },
      }),
    )
}

function seed(file: string, data = '{"keep":true}') {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, data)
}

it('distinguishes an empty file, absence and a failed size probe', () => {
  const file = path.join(root, 'log')
  expect(sizeIfPresent(file)).toBeUndefined()
  seed(file, '')
  expect(sizeIfPresent(file)).toBe(0)
  fault(file, 'statSync')
  expect(() => fileSize(file)).toThrow('EIO')
})

it.each(['', '.bridge-sync.json', '.bridge-notices.json'])('refuses a partial Claude snapshot %s', (suffix) => {
  const file = path.join(root, 'native.jsonl')
  seed(file)
  seed(file + suffix)
  fault(file + suffix, suffix ? 'readFileSync' : 'statSync')
  expect(() => claudeModelSwitch.conversation!({ pump: { file } } as never, 'sync', {} as never)).toThrow('EIO')
  vi.restoreAllMocks()
  expect(fs.readFileSync(file + suffix, 'utf8')).toBe('{"keep":true}')
})

it('keeps held notices on EIO', () => {
  const file = heldNoticesPath(root)
  seed(file, '[]')
  fault(file, 'readFileSync')
  expect(() => readHeldNotices(root)).toThrow('EIO')
  vi.restoreAllMocks()
  expect(fs.readFileSync(file, 'utf8')).toBe('[]')
})
