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

it.each(['', '.bridge-notices.json'])('refuses a partial Claude snapshot %s', (suffix) => {
  const file = path.join(root, 'native.jsonl')
  seed(file)
  seed(file + suffix)
  fault(file + suffix, suffix ? 'readFileSync' : 'statSync')
  expect(() => claudeModelSwitch.conversation!({ pump: { file } } as never, 'sync', {} as never)).toThrow('EIO')
  vi.restoreAllMocks()
  expect(fs.readFileSync(file + suffix, 'utf8')).toBe('{"keep":true}')
})

it('leaves the repaired sync cursor to the journal on undo', () => {
  const file = path.join(root, 'native.jsonl')
  const cursor = file + '.bridge-sync.json'
  seed(file)
  seed(cursor)
  fault(cursor, 'readFileSync')
  const change = claudeModelSwitch.conversation!({ pump: { file } } as never, 'sync', {} as never)
  seed(cursor, '{"repaired":true}')
  change.undo!()
  vi.restoreAllMocks()
  expect(fs.readFileSync(cursor, 'utf8')).toBe('{"repaired":true}')
})

it('keeps held notices on EIO', () => {
  const file = heldNoticesPath(root)
  seed(file, '[]')
  fault(file, 'readFileSync')
  expect(() => readHeldNotices(root)).toThrow('EIO')
  vi.restoreAllMocks()
  expect(fs.readFileSync(file, 'utf8')).toBe('[]')
})

it.each(['{bad', '{}', '[null]'])(
  'keeps damaged held notices separately and accepts the next notice (%s)',
  async (bytes) => {
    const { writeHeldNotices } = await import('../pty/claude-held-notices')
    const transcript = path.join(root, 'chat.jsonl')
    const file = heldNoticesPath(transcript)
    seed(file, bytes)
    expect(readHeldNotices(transcript)).toEqual([])
    const saved = fs.readdirSync(root).filter((name) => name.includes('.damaged-'))
    expect(saved).toHaveLength(1)
    expect(fs.readFileSync(path.join(root, saved[0]!), 'utf8')).toBe(bytes)
    writeHeldNotices(transcript, [{ uuid: 'u', timestamp: 't', role: 'user', meta: true, content: 'ok' }])
    expect(readHeldNotices(transcript)[0]?.content).toBe('ok')
  },
)
