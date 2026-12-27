import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { newestPaths, visiblePaths } from './tools/file-order'
import { STAT_CONCURRENCY } from './tools/fs-shared'
import { userReadDenyFilter } from './user-deny-rules'

const roots: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'deny-search-'))
  roots.push(root)
  const settings = path.join(root, 'rules.json')
  fs.writeFileSync(settings, JSON.stringify({ permissions: { deny: ['Read(./hidden/**)', 'Read(*.key)', 'Read(!public.key)'] } }))
  fs.mkdirSync(path.join(root, 'hidden'))
  fs.symlinkSync(path.join(root, 'hidden'), path.join(root, 'alias'), 'junction')
  return { root, filter: () => userReadDenyFilter(root, { homeDir: root, settingsFiles: [settings] })! }
}

it('checks both spellings and missing suffixes without resolving result paths synchronously', async () => {
  const { root, filter } = fixture()
  const sync = vi.spyOn(fs.realpathSync, 'native')
  const asyncPaths = vi.spyOn(fs.promises, 'realpath')
  const denied = filter()
  const files = ['ok', 'private.key', 'public.key', 'hidden/public.key', 'alias/new/file', 'alias/new/file']
  const results = await Promise.all(files.map(file => denied(path.join(root, file))))
  expect(results).toEqual([false, true, false, true, true, true])
  expect(sync).not.toHaveBeenCalled()
  const aliases = asyncPaths.mock.calls.filter(([file]) => String(file).endsWith('/alias/new/file'))
  expect(aliases).toHaveLength(1)
})

it('waits for decisions before taking the newest page, with bounded concurrency', async () => {
  const { root } = fixture()
  const files = Array.from({ length: STAT_CONCURRENCY * 3 }, (_, i) => path.join(root, String(i)))
  let peak = 0
  let active = 0
  const allowed = new Set([files[1], files.at(-1)])
  const denied = async (file: string) => {
    peak = Math.max(peak, ++active)
    await Promise.resolve()
    active--
    return !allowed.has(file)
  }
  expect(await visiblePaths(files, denied)).toEqual([...allowed])
  expect(peak).toBeLessThanOrEqual(STAT_CONCURRENCY)
  expect(await newestPaths(files, 1, undefined, undefined, denied)).toEqual([files[1]])
  expect(await newestPaths(files.slice(0, 1), 1, undefined, undefined, denied)).toEqual([])
})

it('honors cancellation during a decision, even on the only candidate', async () => {
  const controller = new AbortController()
  const denied = async () => {
    controller.abort(new Error('stopped'))
    return false
  }
  await expect(newestPaths(['one'], 1, controller.signal, undefined, denied)).rejects.toThrow('stopped')
})
