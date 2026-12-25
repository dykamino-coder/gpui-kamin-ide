import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { removeCredentialLeftovers, startCredentialCleanup } from './credential-leftovers'

const HOUR = 60 * 60_000
let home: string
let claude: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-leftovers-'))
  claude = path.join(home, '.claude')
  fs.mkdirSync(claude)
})
afterEach(() => {
  vi.useRealTimers()
  fs.rmSync(home, { recursive: true, force: true })
})

function age(file: string, ageMs: number): void {
  const at = new Date(Date.now() - ageMs)
  fs.utimesSync(file, at, at)
}
function put(name: string, ageMs = 2 * HOUR): string {
  const file = path.join(claude, name)
  fs.writeFileSync(file, 'synthetic')
  age(file, ageMs)
  return file
}
const names = () => fs.readdirSync(claude).sort()

it('removes the files an ended CLI left, and nothing else', async () => {
  put('.credentials.json.tmp.0a1b2c3d4e5f')
  put('.credentials.json.tmp.ff00')
  const kept = [
    '.credentials.json',
    '.credentials.json.bak',
    '.credentials.json.tmp',
    '.credentials.json.tmp.',
    '.credentials.json.tmp.0A1B',
    '.credentials.json.tmp.a1b2.old',
    '.credentials.json.tmp.notes',
    'my.credentials.json.tmp.a1b2',
    'settings.json.tmp.a1b2',
  ]
  // Windows drops a trailing dot, and there the name is the one before it.
  const files = process.platform === 'win32' ? kept.filter((name) => !name.endsWith('.')) : kept
  for (const name of files) put(name)
  expect(await removeCredentialLeftovers(claude)).toBe(2)
  expect(names()).toEqual([...files].sort())
})

it('leaves a file a CLI may still be writing', async () => {
  const file = put('.credentials.json.tmp.a1b2', HOUR - 60_000)
  expect(await removeCredentialLeftovers(claude)).toBe(0)
  age(file, HOUR + 60_000)
  expect(await removeCredentialLeftovers(claude)).toBe(1)
})

it('leaves a folder of that name', async () => {
  const folder = path.join(claude, '.credentials.json.tmp.a1b2')
  fs.mkdirSync(folder)
  age(folder, 2 * HOUR)
  expect(await removeCredentialLeftovers(claude)).toBe(0)
  expect(names()).toEqual(['.credentials.json.tmp.a1b2'])
})

it.skipIf(process.platform === 'win32')('leaves a link of that name and what it points to', async () => {
  const target = put('target')
  const link = path.join(claude, '.credentials.json.tmp.a1b2')
  fs.symlinkSync(target, link)
  fs.lutimesSync(link, new Date(0), new Date(0))
  expect(await removeCredentialLeftovers(claude)).toBe(0)
  expect(names()).toEqual(['.credentials.json.tmp.a1b2', 'target'])
})

it('has nothing to do in a home the CLI never used', async () => {
  expect(await removeCredentialLeftovers(path.join(home, 'absent'))).toBe(0)
})

it('cleans at the start and once a day', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  put('.credentials.json.tmp.a1')
  startCredentialCleanup({ BRIDGE_CONTAINER: '1', HOME: home })
  await vi.waitFor(() => expect(names()).toEqual([]))
  put('.credentials.json.tmp.a2')
  await vi.advanceTimersByTimeAsync(24 * HOUR)
  await vi.waitFor(() => expect(names()).toEqual([]))
  vi.clearAllTimers()
})

it('touches no personal home outside the container', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  put('.credentials.json.tmp.a1')
  startCredentialCleanup({ HOME: home })
  expect(vi.getTimerCount()).toBe(0)
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(names()).toEqual(['.credentials.json.tmp.a1'])
})
