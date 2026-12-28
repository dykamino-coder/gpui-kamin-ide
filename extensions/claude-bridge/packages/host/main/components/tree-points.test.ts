import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TreePoints } from './tree-points'
import type { TreeSaid } from '../../tree-watcher'

interface Opened { root: string; names: string[]; tell: (said: TreeSaid) => void; close: ReturnType<typeof vi.fn<() => void>> }
let base: string
let opened: Opened[]
let noticed: ReturnType<typeof vi.fn<() => void>>
let points: TreePoints
const SKILLS = path.join('.claude', 'skills')

beforeEach(async () => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kamin-points-')))
  opened = []
  noticed = vi.fn<() => void>()
  points = new TreePoints({
    watch: (root, { names }, tell) => {
      const one: Opened = { root, names, tell, close: vi.fn<() => void>() }
      opened.push(one)
      queueMicrotask(() => { tell({ event: 'ready' }) })
      return { ask: (next) => { one.names = next; queueMicrotask(() => { tell({ event: 'ready' }) }) }, close: one.close }
    },
  }, base, [SKILLS], noticed)
  await points.ready
})
afterEach(() => {
  points.close()
  vi.restoreAllMocks()
  fs.rmSync(base, { recursive: true, force: true })
})

it('puts no second watch into the project for a component linked from the project itself', async () => {
  points.linked(path.join(base, 'shared', 'kit'), '1', 'all')
  points.linked(path.join(base, 'notes'), '2', ['one.md', 'two.md'])
  await points.looked()
  expect(opened).toHaveLength(1)
  expect(opened[0]!.names).toEqual([SKILLS, path.join('shared', 'kit'), path.join('notes', 'one.md'), path.join('notes', 'two.md')])
  // What was read before that answer may have changed unheard.
  expect(points.openings).toBe(1)
  await points.looked()
  expect(opened[0]!.names).toEqual([SKILLS])
})

it('watches a component that lies elsewhere for itself, as long as it is linked', async () => {
  const kit = path.join(path.dirname(base), 'elsewhere', 'kit')
  for (let look = 0; look < 2; look++) {
    points.linked(kit, '1', 'all')
    await points.looked()
  }
  expect(opened.map(({ root, names }) => [root, names])).toEqual([[base, [SKILLS]], [kit, ['']]])
  expect(points.openings).toBe(1)
  await points.looked()
  expect(opened[1]!.close).toHaveBeenCalledOnce()
})

it('looks again after a change, after lost events and after a new start of the process', () => {
  expect(noticed).not.toHaveBeenCalled()
  for (const event of ['changed', 'lost', 'ready'] as const) opened[0]!.tell({ event })
  expect(noticed).toHaveBeenCalledTimes(3)
})

it('says once that a folder cannot be watched and goes on without it', async () => {
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
  opened[0]!.tell({ event: 'failed', why: 'no such share' })
  points.linked(path.join(base, 'shared'), '1', 'all')
  await points.looked()
  expect(warned.mock.calls).toEqual([[`[components] No watch on ${base}: no such share`]])
  expect(noticed).not.toHaveBeenCalled()
})
