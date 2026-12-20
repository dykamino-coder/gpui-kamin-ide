import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { JournalCursor } from './journal-cursor'

const dirs: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-cursor-'))
  dirs.push(dir)
  const file = path.join(dir, 'debug.log')
  fs.writeFileSync(file, 'old\n')
  const cursor = new JournalCursor(file)
  cursor.arm()
  return { file, cursor }
}

it('observes only appended lines without synchronous filesystem calls after delivery', async () => {
  const { file, cursor } = fixture()
  fs.appendFileSync(file, 'new\npartial')
  const calls = ['openSync', 'fstatSync', 'readSync', 'statSync', 'closeSync'] as const
  const spies = calls.map((name) => vi.spyOn(fs, name))
  expect(await cursor.read()).toEqual(['new'])
  expect(cursor.caughtUp).toBe(false)
  await fs.promises.appendFile(file, '\n')
  expect(await cursor.read()).toEqual(['partial'])
  expect(cursor.caughtUp).toBe(true)
  expect(spies.map((spy) => spy.mock.calls.length)).toEqual([0, 0, 0, 0, 0])
})

it('discards an observation that finishes after cancel or re-arm', async () => {
  const { file, cursor } = fixture()
  fs.appendFileSync(file, 'obsolete\n')
  const open = fs.promises.open.bind(fs.promises)
  let release!: () => void
  const blocked = new Promise<void>((resolve) => {
    release = resolve
  })
  vi.spyOn(fs.promises, 'open').mockImplementation(async (...args) => {
    await blocked
    return open(...args)
  })
  const read = cursor.read()
  cursor.arm()
  fs.appendFileSync(file, 'current\n')
  release()
  expect(await read).toBeUndefined()
  expect(await cursor.read()).toEqual(['current'])
  cursor.cancel()
  expect(cursor.checkpoint).toBe('inactive')
  expect(await cursor.read()).toBeUndefined()
})

it('preserves a multibyte character across the bounded 64 KiB read', async () => {
  const { file, cursor } = fixture()
  const line = 'x'.repeat(65535) + 'я'
  fs.appendFileSync(file, line + '\n')
  expect(await cursor.read()).toEqual([])
  // Diagnostic logs bound an unfinished line to the last 4096 characters.
  expect(await cursor.read()).toEqual(['x'.repeat(4096) + 'я'])
})
