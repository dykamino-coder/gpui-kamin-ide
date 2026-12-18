import { testDirectorySync } from '../../../test-support/test-directory.mts'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { writeFileMap } from './write-file-map'

let root: string
beforeEach(() => {
  root = testDirectorySync(path.join(os.tmpdir(), 'bridge-file-map-'))
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true })
})

it('bounds simultaneous file writes and waits for the whole batch on failure', async () => {
  let active = 0
  let peak = 0
  let calls = 0
  vi.spyOn(fsp, 'mkdir').mockResolvedValue(undefined)
  vi.spyOn(fsp, 'writeFile').mockImplementation(async () => {
    const first = ++calls === 1
    peak = Math.max(peak, ++active)
    if (!first) await new Promise((resolve) => setImmediate(resolve))
    active--
    if (first) throw new Error('synthetic disk error')
  })
  const files = Object.fromEntries(Array.from({ length: 64 }, (_, i) => ['item-' + i, 'body']))
  await expect(writeFileMap(path.join(root, 'skills'), files)).rejects.toThrow('synthetic disk error')
  expect(active).toBe(0)
  expect(peak).toBeGreaterThan(1)
  expect(calls).toBeLessThanOrEqual(8)
})

it('keeps last-write order for normalized aliases, removes stale files and rejects escapes', async () => {
  const dir = path.join(root, 'skills')
  await writeFileMap(dir, { 'stale.md': 'old' })
  await writeFileMap(dir, {
    '../outside': 'outside',
    'sub/../demo.md': 'old'.repeat(1000),
    'sub/foo': 'foo',
    'sub/bar': 'bar',
    'demo.md': 'new',
  })
  expect(fs.readdirSync(root)).toEqual(['skills'])
  expect(fs.readdirSync(dir).sort()).toEqual(['demo.md', 'sub'])
  expect(fs.readFileSync(path.join(dir, 'demo.md'), 'utf8')).toBe('new')
  expect(fs.readdirSync(path.join(dir, 'sub')).sort()).toEqual(['bar', 'foo'])
})
