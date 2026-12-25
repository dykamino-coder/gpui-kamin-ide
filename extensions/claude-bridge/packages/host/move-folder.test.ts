import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { moveFolder } from './move-folder'

let root: string
const at = (...parts: string[]) => path.join(root, ...parts)
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'move-folder-'))
  fs.mkdirSync(at('from'))
  fs.writeFileSync(at('from', 'file'), 'x')
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

it('waits for another program that has a file of the folder open', async () => {
  const file = fs.openSync(at('from', 'file'), 'r')
  const moved = moveFolder(at('from'), at('to'))
  setTimeout(() => fs.closeSync(file), 60)
  await moved
  expect(fs.readFileSync(at('to', 'file'), 'utf8')).toBe('x')
  expect(fs.existsSync(at('from'))).toBe(false)
})

it('does not wait for a place that is taken, and leaves it as it is', async () => {
  fs.mkdirSync(at('to'))
  fs.writeFileSync(at('to', 'own'), 'keep')
  const start = performance.now()
  await expect(moveFolder(at('from'), at('to'))).rejects.toThrow()
  expect(performance.now() - start).toBeLessThan(1000)
  expect([fs.readdirSync(at('from')), fs.readdirSync(at('to'))]).toEqual([['file'], ['own']])
  await expect(moveFolder(at('none'), at('other'))).rejects.toThrow('ENOENT')
})
