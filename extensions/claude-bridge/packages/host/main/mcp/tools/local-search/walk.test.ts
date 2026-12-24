import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetWalkRoutingForTests, walk, WalkBudgetExceeded } from './walk'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'walk-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))
beforeEach(() => resetWalkRoutingForTests())
afterEach(() => vi.restoreAllMocks())

const unlimited = () => ({ entries: 1e9, bytes: 1e12, deadline: Infinity })
const files = (root: string, budget = unlimited()): string[] | null => {
  const out: string[] = []
  return walk(root, budget, { dir: () => true, file: (_abs, rel) => void out.push(rel) }) ? out.sort() : null
}

describe('bounded walk', () => {
  const root = path.join(tmp, 'tree')
  for (let i = 0; i < 20; i++) fs.mkdirSync(path.join(root, `d${i % 4}`), { recursive: true })
  for (let i = 0; i < 20; i++) fs.writeFileSync(path.join(root, `d${i % 4}`, `f${i}.txt`), '')

  it('lists a tree within the budget and gives up past it', () => {
    expect(files(root)).toHaveLength(20)
    expect(files(root, { ...unlimited(), entries: 10 })).toBeNull()
  })

  it('sends a tree that ran out of budget, and searches covering it, straight to ripgrep', () => {
    expect(files(root, { ...unlimited(), entries: 10 })).toBeNull()
    expect(files(root)).toBeNull()
    expect(files(tmp)).toBeNull()
    // A smaller tree inside it is still walked.
    expect(files(path.join(root, 'd1'))).toEqual(['f1.txt', 'f13.txt', 'f17.txt', 'f5.txt', 'f9.txt'])
    resetWalkRoutingForTests()
    expect(files(root)).toHaveLength(20)
  })

  it('retries a stalled root without sidelining its parent and clears backoff after success', () => {
    let now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const stall = () => {
      const file = vi.fn(() => { throw new WalkBudgetExceeded('time') })
      expect(walk(root, unlimited(), { dir: () => true, file, retryBeforeSpawn: true })).toBe(false)
      expect(file).toHaveBeenCalledOnce()
    }
    const delays = process.platform === 'linux' ? [12, 24, 250, 500] : [250, 500]
    for (const delay of delays) {
      stall()
      expect(files(tmp)).toHaveLength(20)
      now += delay - 1
      expect(files(root)).toBeNull()
      now++
    }
    expect(files(root)).toHaveLength(20)
    stall()
    now += delays[0]!
    expect(files(root)).toHaveLength(20)
  })

  it('keeps a byte limit local to the affected search and expires it after five minutes', () => {
    let now = 0
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const visitor = { dir: () => true, file: () => {}, route: 'grep' }
    expect(walk(root, unlimited(), { ...visitor, file: () => { throw new WalkBudgetExceeded('bytes') } })).toBe(false)
    expect(walk(root, unlimited(), { ...visitor, route: 'glob' })).toBe(true)
    now += 299999
    expect(walk(root, unlimited(), visitor)).toBe(false)
    now++
    expect(walk(root, unlimited(), visitor)).toBe(true)
  })
})

describe('directory read limits', () => {
  const root = path.join(tmp, 'wide')
  beforeEach(() => fs.mkdirSync(root))
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

  it('reads only one extra entry to detect overflow and closes before returning', () => {
    for (let i = 0; i < 20; i++) fs.writeFileSync(path.join(root, String(i)), '')
    const read = vi.spyOn(fs.Dir.prototype, 'readSync')
    const close = vi.spyOn(fs.Dir.prototype, 'closeSync')
    const enter = vi.fn()
    expect(walk(root, { ...unlimited(), entries: 3 }, { enter, dir: () => true, file: () => {} })).toBe(false)
    expect(read).toHaveBeenCalledTimes(4)
    expect(close).toHaveBeenCalledOnce()
    expect(enter).not.toHaveBeenCalled()
  })

  it('stops between batches when the directory itself consumes the deadline', () => {
    const handle = fs.opendirSync(root)
    const read = vi.spyOn(handle, 'readSync').mockReturnValue({ name: 'file' } as fs.Dirent)
    const close = vi.spyOn(handle, 'closeSync')
    vi.spyOn(fs, 'opendirSync').mockReturnValue(handle)
    vi.spyOn(performance, 'now').mockImplementation(() => read.mock.calls.length)
    expect(files(root, { ...unlimited(), deadline: 10, entries: 4000 })).toBeNull()
    expect(read.mock.calls.length).toBeLessThan(4000)
    expect(close).toHaveBeenCalledOnce()
  })

  it('never opens a directory after the deadline', () => {
    const open = vi.spyOn(fs, 'opendirSync')
    expect(files(root, { ...unlimited(), deadline: -1 })).toBeNull()
    expect(open).not.toHaveBeenCalled()
  })

  it('preserves the native listing order at the exact limit, including Unicode names', () => {
    const names = ['z', 'a', 'A2', '\uE000', '😃', 'я']
    for (const name of names) fs.writeFileSync(path.join(root, name), '')
    const seen: string[] = []
    expect(walk(root, { ...unlimited(), entries: names.length }, {
      dir: () => true, file: (_, rel) => void seen.push(rel),
    })).toBe(true)
    expect(seen).toEqual(fs.readdirSync(root, { withFileTypes: true }).map(entry => entry.name))
    const sorted: string[] = []
    expect(walk(root, unlimited(), {
      sortByPath: true, dir: () => true, file: (_, rel) => void sorted.push(rel),
    })).toBe(true)
    expect(sorted).toEqual(['A2', 'a', 'z', 'я', '\uE000', '😃'])
  })
})
