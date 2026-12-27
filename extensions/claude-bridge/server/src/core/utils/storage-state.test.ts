import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { acquireCodexHomeLock, CODEX_HOME_LOCK_FILE } from '../codex/codex-home-lock'
import { prepareAntigravityHome, releaseAntigravityHomeForTests } from '../pty/antigravity-home'
import { choiceFile, loadCodexChoice, writeCodexChoice } from '../pty/codex-choice'
import { compactionFiles, swapIn, putOriginalBack, recoverSwap } from '../stats/database/compaction-files'
import { prepareSyncStorage } from '../sync/storage'
import { readJsonStore } from './json-store'

let root: string
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-unreadable-'))
})
afterEach(() => {
  vi.restoreAllMocks()
  releaseAntigravityHomeForTests()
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

it.each(['readFileSync', 'statSync'] as const)('never steals a lock on %s EIO', (op) => {
  const file = path.join(root, CODEX_HOME_LOCK_FILE)
  seed(file, JSON.stringify({ pid: 123, host: 'fixture', startedAt: 1 }))
  const before = fs.readFileSync(file)
  fault(file, op)
  expect(() => acquireCodexHomeLock(root)).toThrow('EIO')
  vi.restoreAllMocks()
  expect(fs.readFileSync(file)).toEqual(before)
})

it.each(['.gemini/config/hooks.json', '.bridge/trusted-sessions.json', '.gemini/antigravity-cli/settings.json'])(
  'preserves %s on EIO',
  (name) => {
    const file = path.join(root, name)
    seed(path.join(root, '.gemini/antigravity-cli/settings.json'))
    seed(file, name.includes('trusted') ? '{"dirs":["other"]}' : '{"foreign":true}')
    const before = fs.readFileSync(file)
    fault(file, 'readFileSync')
    expect(() => prepareAntigravityHome(root)).toThrow('EIO')
    vi.restoreAllMocks()
    expect(fs.readFileSync(file)).toEqual(before)
  },
)

it.each(['choice', 'store'])('refuses a partial update of %s', (kind) => {
  const file = kind === 'choice' ? choiceFile(root, 't1') : path.join(root, 'settings.json')
  seed(file)
  fault(file, 'readFileSync')
  const read = () => (kind === 'choice' ? loadCodexChoice(root, 't1') : readJsonStore(file))
  expect(read).toThrow('EIO')
  vi.restoreAllMocks()
  expect(fs.readFileSync(file, 'utf8')).toBe('{"keep":true}')
})

it.each(['swap', 'wal', 'rollback', 'recover'])('does not replace an unreadable generation during %s', (op) => {
  const p = compactionFiles(path.join(root, 'db'))
  seed(p.main, 'new')
  seed(p.old, 'old')
  seed(p.tmp, 'copy')
  fault(op === 'wal' ? p.tmp + '.wal' : p.main, 'statSync')
  const action = op === 'rollback' ? putOriginalBack : op === 'recover' ? recoverSwap : swapIn
  expect(() => action(p.main)).toThrow('EIO')
  expect(fs.readFileSync(p.main, 'utf8')).toBe('new')
  expect(fs.readFileSync(p.old, 'utf8')).toBe('old')
})

it('does not copy a legacy tree over an unreadable target', () => {
  const target = path.join(root, 'new')
  const legacy = path.join(root, 'legacy')
  seed(path.join(target, 'marker'), 'new')
  seed(path.join(legacy, 'marker'), 'old')
  fault(target, 'statSync')
  expect(() => prepareSyncStorage(target, legacy)).toThrow('EIO')
  expect(fs.readFileSync(path.join(target, 'marker'), 'utf8')).toBe('new')
})

it.each([
  '.gemini/config/hooks.json',
  '.bridge/trusted-sessions.json',
  '.gemini/antigravity-cli/settings.json',
  'choice',
  'store',
])('keeps broken %s and lets a second launch succeed', (name) => {
  const file = name === 'choice' ? choiceFile(root, 't1') : path.join(root, name)
  seed(path.join(root, '.gemini/antigravity-cli/settings.json'))
  seed(file, '{torn')
  if (name === 'choice') {
    expect(loadCodexChoice(root, 't1')).toBeNull()
    writeCodexChoice(root, 't1', { model: 'chosen' })
    expect(loadCodexChoice(root, 't1')?.model).toBe('chosen')
  } else if (name === 'store') {
    expect(readJsonStore(file)).toEqual({})
    expect(readJsonStore(file)).toEqual({})
  } else {
    prepareAntigravityHome(root)
    releaseAntigravityHomeForTests()
    prepareAntigravityHome(root)
  }
  const kept = fs.readdirSync(path.dirname(file)).filter((x) => x.startsWith(path.basename(file) + '.unreadable-'))
  expect(kept).toHaveLength(1)
  expect(fs.readFileSync(path.join(path.dirname(file), kept[0]!), 'utf8')).toBe('{torn')
})
